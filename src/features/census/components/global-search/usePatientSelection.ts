import { createCachedRuntimeLoader } from '@/services/runtime/createCachedRuntimeLoader';
/**
 * usePatientSelection
 *
 * Handles selecting a patient from search results and loading
 * their movement history and clinical episode documents.
 */

import { useState, useCallback, useRef, useEffect } from 'react';
import type { MasterPatient } from '@/types/domain/patientMaster';
import type {
  PatientHistoryResult,
  PatientHistoryReadResult,
} from '@/features/census/services/patientHistoryService';
import type {
  SelectedPatientDetail,
  EpisodeDocuments,
  ClinicalDocSummary,
} from '@/features/census/components/global-search/globalSearchContracts';
import { buildPatientEpisodeTimelineState } from '@/features/census/components/global-search/patientEpisodeTimelineController';
import {
  buildPatientSelectionDocumentLookupKeys,
  parsePatientSelectionEpisodeLookupKey,
  summarizeClinicalDocuments,
} from '@/features/census/components/global-search/patientSelectionDocumentController';
import { doesClinicalDocumentMatchPatientIdentity } from '@/domain/clinical-episode/clinicalEpisode';
import { hasNonRutLetter } from '@/utils/rutUtils';
import { globalPatientSearchLogger } from '@/hooks/hookLoggers';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';

// ---------------------------------------------------------------------------
// Lazy loaders
// ---------------------------------------------------------------------------

const loadPatientHistory = createCachedRuntimeLoader(
  () => import('@/features/census/services/patientHistoryService')
);
const loadClinicalDocRepo = createCachedRuntimeLoader(
  () => import('@/services/repositories/ClinicalDocumentRepository')
);
const loadClinicalDocPdf = createCachedRuntimeLoader(() => import('@/features/clinical-documents'));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const PDF_PREVIEW_REVOKE_DELAY_MS = 60_000;

const buildPatientHistoryCacheKey = (patient: MasterPatient): string =>
  `${patient.rut}::${patient.updatedAt ?? 0}`;

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export interface UsePatientSelectionReturn {
  selectedPatient: SelectedPatientDetail | null;
  selectPatient: (patient: MasterPatient) => void;
  clearSelection: () => void;
  episodeDocuments: Record<string, EpisodeDocuments>;
  loadEpisodeDocuments: (episodeKey: string, clinicalEpisodeId?: string) => void;
  downloadDocumentPdf: (docId: string, docType: string) => Promise<void>;
  resetSelection: () => void;
}

export function usePatientSelection(): UsePatientSelectionReturn {
  const [selectedPatient, setSelectedPatient] = useState<SelectedPatientDetail | null>(null);
  const [episodeDocuments, setEpisodeDocuments] = useState<Record<string, EpisodeDocuments>>({});
  const historyCacheRef = useRef(new Map<string, PatientHistoryResult | null>());
  const historyRequestRef = useRef(
    new Map<
      string,
      {
        promise: Promise<PatientHistoryReadResult>;
        controller: AbortController;
      }
    >()
  );
  const selectionRevisionRef = useRef(0);
  const activeControllerRef = useRef<AbortController | null>(null);

  const cancelHistory = useCallback(() => {
    selectionRevisionRef.current++;
    for (const request of historyRequestRef.current.values()) request.controller.abort();
    historyRequestRef.current.clear();
    activeControllerRef.current = null;
  }, []);
  useEffect(() => cancelHistory, [cancelHistory]);

  const selectPatient = useCallback(async (patient: MasterPatient) => {
    setEpisodeDocuments({});
    const cacheKey = buildPatientHistoryCacheKey(patient);
    const selectionRevision = ++selectionRevisionRef.current;
    for (const [key, request] of historyRequestRef.current) {
      if (key !== cacheKey) {
        request.controller.abort();
        historyRequestRef.current.delete(key);
      }
    }
    const cachedHistory = historyCacheRef.current.get(cacheKey);
    if (historyCacheRef.current.has(cacheKey)) {
      setSelectedPatient({
        master: patient,
        history: cachedHistory ?? null,
        isLoadingHistory: false,
        timelineState: buildPatientEpisodeTimelineState(patient, cachedHistory ?? null),
      });
      return;
    }

    const pendingHistoryRequest = historyRequestRef.current.get(cacheKey);
    setSelectedPatient(prev => ({
      master: patient,
      history: null,
      isLoadingHistory: true,
      historyRecordsRead:
        pendingHistoryRequest && prev && buildPatientHistoryCacheKey(prev.master) === cacheKey
          ? prev.historyRecordsRead
          : 0,
      timelineState: buildPatientEpisodeTimelineState(patient, null),
    }));

    try {
      let historyRequest = pendingHistoryRequest;
      if (!historyRequest) {
        const controller = new AbortController();
        const promise = loadPatientHistory()
          .then(historyModule =>
            historyModule.getPatientMovementHistoryDetailed(patient.rut, {
              documentType: hasNonRutLetter(patient.rut) ? 'Pasaporte' : 'RUT',
              forceFullRemoteHydration: true,
              hospitalizationHints: patient.hospitalizations ?? [],
              lastAdmission: patient.lastAdmission,
              lastDischarge: patient.lastDischarge,
              signal: controller.signal,
              onProgress: recordsRead => {
                if (controller.signal.aborted || activeControllerRef.current !== controller) return;
                setSelectedPatient(prev =>
                  prev && buildPatientHistoryCacheKey(prev.master) === cacheKey
                    ? { ...prev, historyRecordsRead: recordsRead }
                    : prev
                );
              },
            })
          )
          .finally(() => {
            if (historyRequestRef.current.get(cacheKey)?.controller === controller) {
              historyRequestRef.current.delete(cacheKey);
            }
          });
        historyRequest = { promise, controller };
        historyRequestRef.current.set(cacheKey, historyRequest);
      }
      activeControllerRef.current = historyRequest.controller;

      const { history, source } = await historyRequest.promise;
      if (
        historyRequest.controller.signal.aborted ||
        selectionRevisionRef.current !== selectionRevision
      )
        return;
      if (source === 'server') historyCacheRef.current.set(cacheKey, history);
      setSelectedPatient(prev =>
        prev && prev.master.rut === patient.rut
          ? {
              ...prev,
              history,
              historyWarning:
                source === 'local'
                  ? 'Historial parcial: no se pudo consultar el servidor. Se muestran los datos disponibles localmente.'
                  : null,
              isLoadingHistory: false,
              timelineState: buildPatientEpisodeTimelineState(patient, history),
            }
          : prev
      );
    } catch (err) {
      if (selectionRevisionRef.current !== selectionRevision) return;
      globalPatientSearchLogger.warn(`Failed to load history for ${patient.rut}`, err);
      setSelectedPatient(prev =>
        prev && prev.master.rut === patient.rut
          ? {
              ...prev,
              isLoadingHistory: false,
              historyWarning: 'No se pudo cargar el historial. Puedes reintentar la consulta.',
              timelineState: buildPatientEpisodeTimelineState(patient, null),
            }
          : prev
      );
    }
  }, []);

  const clearSelection = useCallback(() => {
    cancelHistory();
    setSelectedPatient(null);
    setEpisodeDocuments({});
  }, [cancelHistory]);

  const loadEpisodeDocuments = useCallback(
    async (compositeKey: string, explicitClinicalEpisodeId?: string) => {
      const parsed = parsePatientSelectionEpisodeLookupKey(compositeKey);
      if (!parsed) {
        globalPatientSearchLogger.warn(`Malformed episode key: ${compositeKey}`);
        return;
      }

      const revision = selectionRevisionRef.current;
      const admissionDates = new Set([
        ...(selectedPatient?.master.hospitalizations ?? [])
          .filter(event => event.type === 'Ingreso')
          .map(event => event.date),
        ...(selectedPatient?.timelineState.groupedEpisodes ?? [])
          .filter(episode => episode.admission.type === 'Ingreso')
          .map(episode => episode.admission.date),
      ]);
      const matchedGroupedEpisode = selectedPatient?.timelineState.groupedEpisodes.find(
        episode =>
          episode.admission.type === 'Ingreso' && episode.admission.date === parsed.admissionDate
      );
      const masterCanonicalEpisodeId =
        selectedPatient?.master.lastClinicalEpisodeId?.trim() &&
        (!selectedPatient.master.lastAdmission ||
          selectedPatient.master.lastAdmission === parsed.admissionDate)
          ? selectedPatient.master.lastClinicalEpisodeId.trim()
          : undefined;
      const canonicalEpisodeId =
        explicitClinicalEpisodeId?.trim() ||
        matchedGroupedEpisode?.clinicalEpisodeId?.trim() ||
        masterCanonicalEpisodeId;

      setEpisodeDocuments(prev => {
        if (prev[compositeKey]?.isLoading || prev[compositeKey]?.docs.length) return prev;
        return { ...prev, [compositeKey]: { episodeKey: compositeKey, docs: [], isLoading: true } };
      });

      try {
        const docMod = await loadClinicalDocRepo();
        const candidateKeys = buildPatientSelectionDocumentLookupKeys(parsed);

        let foundDocs: ClinicalDocSummary[] = [];
        if (canonicalEpisodeId) {
          if (revision !== selectionRevisionRef.current) return;
          const canonicalRecords =
            await docMod.ClinicalDocumentRepository.listByEpisode(canonicalEpisodeId);
          const activeCanonicalDocs = canonicalRecords.filter(
            document =>
              document.status !== 'archived' &&
              doesClinicalDocumentMatchPatientIdentity(document, parsed.rut)
          );
          if (activeCanonicalDocs.length > 0) {
            foundDocs = summarizeClinicalDocuments(activeCanonicalDocs, canonicalEpisodeId);
          }
        }

        if (foundDocs.length === 0) {
          for (const candidateKey of candidateKeys) {
            if (revision !== selectionRevisionRef.current) return;
            const candidateDate =
              parsePatientSelectionEpisodeLookupKey(candidateKey)?.admissionDate;
            const exactDay = candidateDate === parsed.admissionDate;
            if (!candidateDate || (!exactDay && admissionDates.has(candidateDate))) continue;
            const records = await docMod.ClinicalDocumentRepository.listByEpisode(candidateKey);
            // An adjacent key is only a lookup hint. The saved admission or originating census
            // must place a legacy document in the requested stay.
            const docs = records.filter(document => {
              if (
                document.status === 'archived' ||
                !doesClinicalDocumentMatchPatientIdentity(document, parsed.rut)
              ) {
                return false;
              }
              if (!exactDay)
                return (
                  (document.admissionDate || document.sourceDailyRecordDate) ===
                  parsed.admissionDate
                );
              return (
                !document.admissionDate ||
                document.admissionDate === parsed.admissionDate ||
                !admissionDates.has(document.admissionDate)
              );
            });
            if (docs.length > 0) {
              foundDocs = summarizeClinicalDocuments(docs, candidateKey);
              break;
            }
          }
        }

        if (revision !== selectionRevisionRef.current) return;
        setEpisodeDocuments(prev => ({
          ...prev,
          [compositeKey]: { episodeKey: compositeKey, docs: foundDocs, isLoading: false },
        }));
      } catch (err) {
        if (revision !== selectionRevisionRef.current) return;
        globalPatientSearchLogger.warn(`Failed to load documents for ${compositeKey}`, err);
        setEpisodeDocuments(prev => ({
          ...prev,
          [compositeKey]: {
            episodeKey: compositeKey,
            docs: [],
            isLoading: false,
            loadFailed: true,
          },
        }));
      }
    },
    [selectedPatient]
  );

  /** Generate a clinical document PDF and open it in a new browser tab for preview. */
  const downloadDocumentPdf = useCallback(async (docId: string, _docType: string) => {
    try {
      const [docMod, pdfMod] = await Promise.all([loadClinicalDocRepo(), loadClinicalDocPdf()]);

      const record = await docMod.ClinicalDocumentRepository.get(docId);
      if (!record) {
        globalPatientSearchLogger.warn(`Document not found for PDF preview: ${docId}`);
        return;
      }

      const blob = await pdfMod.generateClinicalDocumentPdfBlob(record);
      const url = URL.createObjectURL(blob);
      const openedWindow = defaultBrowserWindowRuntime.open(url, '_blank');
      if (!openedWindow) {
        URL.revokeObjectURL(url);
        return;
      }
      openedWindow.opener = null;
      globalThis.setTimeout(() => {
        URL.revokeObjectURL(url);
      }, PDF_PREVIEW_REVOKE_DELAY_MS);
    } catch (err) {
      globalPatientSearchLogger.error(`PDF preview failed for document ${docId}`, err);
      throw err;
    }
  }, []);

  const resetSelection = useCallback(() => {
    cancelHistory();
    setSelectedPatient(null);
    setEpisodeDocuments({});
    historyCacheRef.current.clear();
    historyRequestRef.current.clear();
  }, [cancelHistory]);

  return {
    selectedPatient,
    selectPatient,
    clearSelection,
    episodeDocuments,
    loadEpisodeDocuments,
    downloadDocumentPdf,
    resetSelection,
  };
}
