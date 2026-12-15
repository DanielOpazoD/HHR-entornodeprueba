import { createCachedRuntimeLoader } from '@/services/runtime/createCachedRuntimeLoader';
/**
 * usePatientSelection
 *
 * Handles selecting a patient from search results and loading
 * their movement history and clinical episode documents.
 */

import { useState, useCallback, useRef, useEffect } from 'react';
import type { MasterPatient } from '@/types/domain/patientMaster';
import type { PatientHistoryResult } from '@/features/census/services/patientHistoryService';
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
import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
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
  const pendingHistory = useRef<{ key: string; controller: AbortController } | null>(null);
  const pendingDocuments = useRef(new Set<string>());
  const selectionRevisionRef = useRef(0);
  const cancelHistory = useCallback(() => {
    selectionRevisionRef.current++;
    pendingHistory.current?.controller.abort();
    pendingHistory.current = null;
    pendingDocuments.current.clear();
  }, []);
  useEffect(() => cancelHistory, [cancelHistory]);

  const selectPatient = useCallback(
    async (patient: MasterPatient) => {
      const key = buildPatientHistoryCacheKey(patient);
      if (pendingHistory.current?.key === key) return;
      cancelHistory();
      setEpisodeDocuments({});
      const cached = historyCacheRef.current.get(key);
      setSelectedPatient({
        master: patient,
        history: cached ?? null,
        isLoadingHistory: cached === undefined,
        historyRecordsRead: 0,
        timelineState: buildPatientEpisodeTimelineState(patient, cached ?? null),
      });
      if (cached !== undefined) return;
      const controller = new AbortController();
      const { signal } = controller;
      pendingHistory.current = { key, controller };
      try {
        const service = await loadPatientHistory();
        if (signal.aborted) return;
        const { history, source } = await service.getPatientMovementHistoryDetailed(patient.rut, {
          documentType: hasNonRutLetter(patient.rut) ? 'Pasaporte' : 'RUT',
          forceFullRemoteHydration: true,
          signal,
          onProgress: historyRecordsRead => {
            if (!signal.aborted)
              setSelectedPatient(prev => prev && { ...prev, historyRecordsRead });
          },
        });
        if (signal.aborted) return;
        if (source === 'server') historyCacheRef.current.set(key, history);
        setSelectedPatient({
          master: patient,
          history,
          isLoadingHistory: false,
          historyWarning:
            source === 'local'
              ? 'Historial parcial: no se pudo consultar el servidor. Se muestran los datos disponibles localmente.'
              : null,
          timelineState: buildPatientEpisodeTimelineState(patient, history),
        });
      } catch (err) {
        if (signal.aborted) return;
        globalPatientSearchLogger.warn('Failed to load patient episode history', err);
        setSelectedPatient(
          prev =>
            prev && {
              ...prev,
              isLoadingHistory: false,
              historyWarning: 'No se pudo cargar el historial. Puedes reintentar la consulta.',
            }
        );
      } finally {
        if (!signal.aborted) pendingHistory.current = null;
      }
    },
    [cancelHistory]
  );

  const clearSelection = useCallback(() => {
    cancelHistory();
    setSelectedPatient(null);
    setEpisodeDocuments({});
  }, [cancelHistory]);

  const loadEpisodeDocuments = useCallback(
    async (compositeKey: string, explicitClinicalEpisodeId?: string) => {
      const parsed = parsePatientSelectionEpisodeLookupKey(compositeKey);
      if (!parsed || selectedPatient?.isLoadingHistory) return;
      const revision = selectionRevisionRef.current;
      const admissions = new Set<string>();
      let shared = false;
      let matchedId: string | undefined;
      for (const event of selectedPatient?.master.hospitalizations ?? []) {
        if (event.type === 'Ingreso') admissions.add(event.date);
      }
      for (const episode of selectedPatient?.timelineState.groupedEpisodes ?? []) {
        if (episode.admission.type !== 'Ingreso') continue;
        const { date } = episode.admission;
        admissions.add(date);
        if (date !== parsed.admissionDate) continue;
        shared ||= Boolean(episode.sharedAdmissionDate);
        if (!explicitClinicalEpisodeId || episode.clinicalEpisodeId === explicitClinicalEpisodeId)
          matchedId = episode.clinicalEpisodeId;
      }
      if (shared && (!explicitClinicalEpisodeId || !matchedId)) return;
      const canonical = resolveAccreditedClinicalEpisodeId({
        clinicalEpisodeId: explicitClinicalEpisodeId || matchedId,
      });
      const key = canonical || compositeKey;
      if (pendingDocuments.current.has(key)) return;
      pendingDocuments.current.add(key);
      const update = (state: EpisodeDocuments) => {
        if (revision === selectionRevisionRef.current)
          setEpisodeDocuments(prev => ({ ...prev, [key]: state }));
      };
      update({ episodeKey: key, docs: [], isLoading: true });
      try {
        const { ClinicalDocumentRepository } = await loadClinicalDocRepo();
        const keys = shared ? [] : buildPatientSelectionDocumentLookupKeys(parsed);
        if (canonical) keys.unshift(canonical);
        let docs: ClinicalDocSummary[] = [];
        for (const candidate of keys) {
          if (revision !== selectionRevisionRef.current) return;
          const isCanonical = candidate === canonical;
          const date = isCanonical
            ? parsed.admissionDate
            : parsePatientSelectionEpisodeLookupKey(candidate)?.admissionDate;
          const adjacent = date !== parsed.admissionDate;
          if (!date || (adjacent && admissions.has(date))) continue;
          const records = await ClinicalDocumentRepository.listByEpisode(candidate);
          const matching = records.filter(document => {
            if (
              document.status === 'archived' ||
              !doesClinicalDocumentMatchPatientIdentity(document, parsed.rut)
            )
              return false;
            if (isCanonical) return true;
            // An adjacent key needs evidence from the originating census or admission.
            if (adjacent)
              return (
                (document.admissionDate || document.sourceDailyRecordDate) === parsed.admissionDate
              );
            return (
              !document.admissionDate ||
              document.admissionDate === parsed.admissionDate ||
              !admissions.has(document.admissionDate)
            );
          });
          if (matching.length) {
            docs = summarizeClinicalDocuments(matching, candidate);
            break;
          }
        }
        update({ episodeKey: key, docs, isLoading: false });
      } catch (err) {
        if (revision !== selectionRevisionRef.current) return;
        globalPatientSearchLogger.warn('Failed to load episode documents', err);
        update({ episodeKey: key, docs: [], isLoading: false, loadFailed: true });
      } finally {
        if (revision === selectionRevisionRef.current) pendingDocuments.current.delete(key);
      }
    },
    [selectedPatient]
  );

  /** Generate a clinical document PDF and open it in a new browser tab for preview. */
  const downloadDocumentPdf = useCallback(async (docId: string, _docType: string) => {
    const revision = selectionRevisionRef.current;
    const [docMod, pdfMod] = await Promise.all([loadClinicalDocRepo(), loadClinicalDocPdf()]);
    if (revision !== selectionRevisionRef.current) return;
    const record = await docMod.ClinicalDocumentRepository.get(docId);
    if (revision !== selectionRevisionRef.current) return;
    if (!record) throw new Error('Document unavailable');
    const blob = await pdfMod.generateClinicalDocumentPdfBlob(record);
    if (revision !== selectionRevisionRef.current) return;
    const url = URL.createObjectURL(blob);
    const openedWindow = defaultBrowserWindowRuntime.open(url, '_blank');
    if (!openedWindow) {
      URL.revokeObjectURL(url);
      throw new Error('PDF preview blocked');
    }
    openedWindow.opener = null;
    globalThis.setTimeout(() => URL.revokeObjectURL(url), PDF_PREVIEW_REVOKE_DELAY_MS);
  }, []);

  const resetSelection = useCallback(() => {
    clearSelection();
    historyCacheRef.current.clear();
  }, [clearSelection]);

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
