/**
 * GlobalPatientSearchModal
 *
 * Command-palette style modal for searching patients globally
 * across all dates by name, last name, or RUT.
 */
import { readClinicalTimestamp } from '@/utils/dateDisplayUtils';

import React, { Suspense, useRef, useEffect, useCallback, useState } from 'react';
import { createPortal } from 'react-dom';
import { Search, X, Loader2, Users } from 'lucide-react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { useGlobalPatientSearch } from '@/features/census/components/global-search/useGlobalPatientSearch';
import { PatientSearchResultItem } from '@/features/census/components/global-search/PatientSearchResultItem';
import { PatientEpisodeTimeline } from '@/features/census/components/global-search/PatientEpisodeTimeline';
import { SearchResultsSkeleton } from '@/features/census/components/global-search/SearchResultsSkeleton';
import type { ClinicalDocSummary } from '@/features/census/components/global-search/globalSearchContracts';
import type { ClinicalDocumentsWorkspacePatientContract } from '@/features/clinical-documents';
import {
  buildClinicalEpisodeKey,
  resolveAdmissionDateFromClinicalEpisodeKey,
} from '@/domain/clinical-episode/clinicalEpisode';
import { hasNonRutLetter } from '@/utils/rutUtils';
import { useBaseModalLifecycle } from '@/hooks/useBaseModalLifecycle';

const LazyClinicalDocumentsModal = lazyWithRetry(() =>
  import('@/features/clinical-documents').then(module => ({
    default: module.ClinicalDocumentsModal,
  }))
);

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface GlobalPatientSearchModalProps {
  isOpen: boolean;
  onClose: () => void;
  onNavigateToDate?: (isoDate: string) => void;
}

interface ActiveClinicalDocumentsViewer {
  patient: ClinicalDocumentsWorkspacePatientContract;
  currentDateString: string;
  bedId: string;
  initialDocumentId?: string;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export const GlobalPatientSearchModal: React.FC<GlobalPatientSearchModalProps> = ({
  isOpen,
  onClose,
  onNavigateToDate,
}) => {
  const search = useGlobalPatientSearch();
  const [activeClinicalDocumentsViewer, setActiveClinicalDocumentsViewer] =
    useState<ActiveClinicalDocumentsViewer | null>(null);

  const handleClose = useCallback(() => {
    setActiveClinicalDocumentsViewer(null);
    onClose();
  }, [onClose]);

  const handleNavigateToDate = useCallback(
    (isoDate: string) => {
      handleClose();
      onNavigateToDate?.(isoDate);
    },
    [handleClose, onNavigateToDate]
  );
  const handleOpenClinicalDocument = useCallback(
    (doc: ClinicalDocSummary) => {
      const patient = search.selectedPatient?.master;
      if (!patient) return;

      const parsedAdmissionDate = resolveAdmissionDateFromClinicalEpisodeKey(doc.episodeKey);
      const matchedEpisode = search.selectedPatient?.timelineState.groupedEpisodes.find(
        episode =>
          episode.clinicalEpisodeId === doc.episodeKey ||
          buildClinicalEpisodeKey(patient.rut, episode.admission.date) === doc.episodeKey ||
          (parsedAdmissionDate && episode.admission.date === parsedAdmissionDate)
      );

      const admissionDate =
        matchedEpisode?.admission.date ||
        parsedAdmissionDate ||
        patient.lastAdmission ||
        search.selectedPatient?.history?.firstSeen;
      const closureEvent = matchedEpisode?.discharge;
      const closureKind = closureEvent
        ? closureEvent.type === 'Traslado'
          ? ('transfer' as const)
          : ('discharge' as const)
        : undefined;
      const closureDate = closureEvent?.date;

      setActiveClinicalDocumentsViewer({
        patient: {
          patientName: patient.fullName,
          rut: patient.rut,
          documentType: hasNonRutLetter(patient.rut) ? 'Pasaporte' : 'RUT',
          birthDate: patient.birthDate,
          admissionDate,
          firstSeenDate: admissionDate,
          clinicalEpisodeId: doc.episodeKey,
          ...(closureKind && closureDate
            ? {
                episodeClosureKind: closureKind,
                episodeClosureDate: closureDate,
                ...(closureKind === 'transfer'
                  ? { transferDate: closureDate }
                  : { dischargeDate: closureDate }),
              }
            : {}),
        },
        currentDateString: admissionDate || readClinicalTimestamp(doc.updatedAt)?.iso || '',
        bedId: 'global-search',
        initialDocumentId: doc.id,
      });
    },
    [search.selectedPatient]
  );
  const inputRef = useRef<HTMLInputElement>(null);
  const resetRef = useRef(search.reset);
  const { modalRef } = useBaseModalLifecycle({
    isOpen,
    onClose: handleClose,
    initialFocusRef: inputRef,
    closeOnEscape: false,
  });

  useEffect(() => {
    resetRef.current = search.reset;
  }, [search.reset]);

  // Reset search state on close
  useEffect(() => {
    if (!isOpen) {
      resetRef.current();
    }
  }, [isOpen]);

  // Handle Escape at document level so clicking non-focusable areas inside the dialog
  // (which moves focus to document.body) never breaks closing or stepping back.
  useEffect(() => {
    if (!isOpen) return undefined;

    const handleDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape' || activeClinicalDocumentsViewer) return;
      event.preventDefault();
      if (search.selectedPatient) {
        setActiveClinicalDocumentsViewer(null);
        search.clearSelection();
      } else {
        handleClose();
      }
    };

    document.addEventListener('keydown', handleDocumentKeyDown);
    return () => document.removeEventListener('keydown', handleDocumentKeyDown);
  }, [isOpen, activeClinicalDocumentsViewer, search, handleClose]);

  // ---- Keyboard navigation ----
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (activeClinicalDocumentsViewer) return;

      // Only navigate results when no patient is selected
      if (search.selectedPatient) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        search.setSelectedIndex(Math.min(search.selectedIndex + 1, search.results.length - 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        search.setSelectedIndex(Math.max(search.selectedIndex - 1, 0));
      } else if (e.key === 'Enter' && search.results.length > 0) {
        e.preventDefault();
        const patient = search.results[search.selectedIndex];
        if (patient) search.selectPatient(patient);
      }
    },
    [activeClinicalDocumentsViewer, search]
  );

  // ---- Backdrop click ----
  const handleBackdropClick = useCallback(
    (e: React.MouseEvent) => {
      if (activeClinicalDocumentsViewer) return;
      if (e.target === e.currentTarget) {
        handleClose();
      }
    },
    [activeClinicalDocumentsViewer, handleClose]
  );

  if (!isOpen) return null;

  return createPortal(
    <div
      ref={modalRef}
      tabIndex={-1}
      className="fixed inset-0 z-[100] flex items-start justify-center pt-[2vh] px-4 outline-none"
      onClick={handleBackdropClick}
      onKeyDown={handleKeyDown}
      role="dialog"
      aria-modal="true"
      aria-label="Buscar paciente"
    >
      {/* Backdrop */}
      <div
        aria-hidden="true"
        data-testid="global-search-backdrop"
        onClick={handleBackdropClick}
        className="fixed inset-0 bg-black/40 backdrop-blur-sm animate-fade-in"
      />

      {/* Modal panel */}
      <div className="relative w-full max-w-3xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden animate-scale-in flex flex-col max-h-[94vh]">
        {/* Search header */}
        <div className="flex items-center gap-3 px-4 py-3 border-b border-slate-200">
          <Search size={18} className="text-slate-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={search.query}
            onChange={e => search.setQuery(e.target.value)}
            placeholder="Buscar por nombre, apellido o RUT…"
            className="flex-1 text-sm text-slate-800 placeholder-slate-400 outline-none bg-transparent"
            autoComplete="off"
            spellCheck={false}
          />
          {search.isSearching && (
            <Loader2 size={16} className="text-medical-500 animate-spin shrink-0" />
          )}
          <div className="flex items-center gap-1.5 shrink-0">
            <kbd className="hidden sm:inline-flex items-center text-[10px] font-mono text-slate-400 bg-slate-100 rounded px-1.5 py-0.5 border border-slate-200">
              ESC
            </kbd>
            <button
              type="button"
              onClick={handleClose}
              className="p-1 rounded-md text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors"
              aria-label="Cerrar"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Content area */}
        <div className="flex-1 min-h-0 overflow-y-auto">
          {/* Detail view when a patient is selected */}
          {search.selectedPatient && (
            <div className="p-3">
              <PatientEpisodeTimeline
                patient={search.selectedPatient.master}
                history={search.selectedPatient.history}
                isLoadingHistory={search.selectedPatient.isLoadingHistory}
                historyWarning={search.selectedPatient.historyWarning}
                historyRecordsRead={search.selectedPatient.historyRecordsRead}
                onRetryHistory={() => {
                  if (search.selectedPatient) search.selectPatient(search.selectedPatient.master);
                }}
                timelineState={search.selectedPatient.timelineState}
                episodeDocuments={search.episodeDocuments}
                onLoadDocuments={search.loadEpisodeDocuments}
                onDownloadPdf={search.downloadDocumentPdf}
                onOpenClinicalDocument={handleOpenClinicalDocument}
                onNavigateToDate={onNavigateToDate ? handleNavigateToDate : undefined}
                onBack={search.clearSelection}
              />
            </div>
          )}

          {/* Results list */}
          {!search.selectedPatient && (
            <>
              {/* Empty state: initial */}
              {!search.hasSearched && !search.isSearching && search.query.length < 2 && (
                <div className="flex flex-col items-center justify-center py-12 text-slate-400">
                  <Users size={32} className="mb-2 text-slate-300" />
                  <p className="text-sm">Escribe para buscar en todo el historial</p>
                  <p className="text-[10px] mt-1 text-slate-300">
                    Busca por nombre, apellido o RUT del paciente
                  </p>
                </div>
              )}

              {/* Skeleton loading */}
              {search.isSearching && <SearchResultsSkeleton />}

              {/* No results */}
              {search.hasSearched &&
                !search.isSearching &&
                !search.searchError &&
                search.results.length === 0 && (
                  <div className="flex flex-col items-center justify-center py-12 text-slate-400">
                    <Search size={28} className="mb-2 text-slate-300" />
                    <p className="text-sm">
                      No se encontraron pacientes para &ldquo;{search.query}&rdquo;
                    </p>
                    <p className="text-[10px] mt-1 text-slate-300">Intenta con otro nombre o RUT</p>
                  </div>
                )}

              {/* Results */}
              {search.results.length > 0 && (
                <div className="py-1">
                  <div className="px-4 py-1.5">
                    <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">
                      {search.results.length} resultado{search.results.length !== 1 ? 's' : ''}
                    </span>
                  </div>
                  {search.results.map((patient, index) => (
                    <PatientSearchResultItem
                      key={patient.rut}
                      patient={patient}
                      isSelected={index === search.selectedIndex}
                      onClick={() => search.selectPatient(patient)}
                      searchQuery={search.query}
                    />
                  ))}
                </div>
              )}
              {search.searchError && !search.isSearching && (
                <div role="alert" className="py-12 text-center text-slate-500">
                  <p className="text-sm">{search.searchError}</p>
                  <button
                    type="button"
                    onClick={search.retrySearch}
                    className="mt-2 text-sm text-blue-600"
                  >
                    Reintentar
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        {!search.selectedPatient && (
          <div className="flex items-center gap-4 px-4 py-2 border-t border-slate-100 bg-slate-50/80 text-[10px] text-slate-400">
            <span className="flex items-center gap-1">
              <kbd className="font-mono bg-slate-100 rounded px-1 py-0.5 border border-slate-200 text-[9px]">
                &uarr;&darr;
              </kbd>
              navegar
            </span>
            <span className="flex items-center gap-1">
              <kbd className="font-mono bg-slate-100 rounded px-1 py-0.5 border border-slate-200 text-[9px]">
                Enter
              </kbd>
              seleccionar
            </span>
            <span className="flex items-center gap-1">
              <kbd className="font-mono bg-slate-100 rounded px-1 py-0.5 border border-slate-200 text-[9px]">
                ESC
              </kbd>
              cerrar
            </span>
          </div>
        )}
      </div>
      {activeClinicalDocumentsViewer ? (
        <Suspense fallback={null}>
          <LazyClinicalDocumentsModal
            isOpen
            onClose={() => setActiveClinicalDocumentsViewer(null)}
            patient={activeClinicalDocumentsViewer.patient}
            currentDateString={activeClinicalDocumentsViewer.currentDateString}
            bedId={activeClinicalDocumentsViewer.bedId}
            initialDocumentId={activeClinicalDocumentsViewer.initialDocumentId}
          />
        </Suspense>
      ) : null}
    </div>,
    document.body
  );
};
