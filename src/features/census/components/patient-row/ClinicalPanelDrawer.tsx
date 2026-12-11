/**
 * ClinicalPanelDrawer — "Panel clínico" del paciente (vista Eloísa en vivo).
 *
 * Fetched on demand from Ficha Médico: evolutions/handoffs by profession,
 * daily indications (inactive entries collapsed), and care execution grouped by day.
 *
 * Nothing is persisted in HHR/Firestore: it is a live read-only view, so the clinical text never
 * widens the app's data footprint. Requires the Ficha Médico tab (same requirement as the rest of
 * the Eloísa sync); degrades to an error state with retry.
 */

import React, { useEffect, useRef, useState } from 'react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { ChevronLeft, ChevronRight, Compass, FileDown, RefreshCw } from 'lucide-react';
import { type EvolutionProfession } from '@/features/rayen-import/clinical-panel';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';
import { useScrollLock } from '@/hooks/useScrollLock';
import { CareDayCard, EvolutionCard, IndicationDayCard } from './ClinicalPanelSections';
import { ClinicalPanelHistoryPrintButton } from './ClinicalPanelHistoryPrintButton';
import { ClinicalPanelHeading } from './ClinicalPanelHeading';
import { RayenEncounterButton } from './RayenEncounterButton';
import { PatientDocumentManagerButton } from './PatientDocumentManagerButton';
import { useClinicalPanelSnapshot } from './useClinicalPanelSnapshot';
import { ClinicalPanelUnavailable } from './ClinicalPanelUnavailable';
import { ClinicalPanelPrescriptionButton } from './ClinicalPanelPrescriptionButton';
import { ClinicalPanelProfessionTabs } from './ClinicalPanelProfessionTabs';
import {
  readClinicalPanelWidePreference,
  writeClinicalPanelWidePreference,
} from './clinicalPanelWidthPreference';

/** Static placeholders occupy the same reading area as the first clinical notes. */
const ClinicalPanelLoadingContent: React.FC = () => (
  <div role="status" aria-busy="true" data-testid="clinical-panel-loading-content">
    <span className="sr-only">Consultando Ficha Médico…</span>
    <div
      aria-hidden="true"
      className="divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200 bg-white"
    >
      {[0, 1, 2].map(index => (
        <div key={index} className="min-h-28 space-y-3 px-3 py-3.5">
          <div className="flex items-center justify-between gap-3">
            <span className="h-3 w-28 rounded bg-slate-100" />
            <span className="h-2.5 w-20 rounded bg-slate-100" />
          </div>
          <div className="space-y-2">
            <div className="h-2.5 w-full rounded bg-slate-100" />
            <div className="h-2.5 w-5/6 rounded bg-slate-100" />
          </div>
        </div>
      ))}
    </div>
  </div>
);

const PatientDocumentManagerDialog = lazyWithRetry(() =>
  import('./PatientDocumentManagerDialog').then(module => ({
    default: module.PatientDocumentManagerDialog,
  }))
);

const ClinicalPanelAntecedents = lazyWithRetry(() =>
  import('./ClinicalPanelAntecedents').then(module => ({
    default: module.ClinicalPanelAntecedents,
  }))
);

interface ClinicalPanelDrawerProps {
  bedId: string;
  patientName: string;
  patientRun?: string;
  patientDocumentType?: 'RUT' | 'Pasaporte';
  patientAge?: string;
  diagnosis?: string;
  clinicalEpisodeId: string;
  admissionDate?: string;
  censusDate?: string;
  encounterRouteHint?: 'medical' | 'nurse';
  canNavigatePrevious?: boolean;
  canNavigateNext?: boolean;
  onNavigatePrevious?: () => void;
  onNavigateNext?: () => void;
  onOpenHospitalizationReports: () => void;
  /** Opens the clinical explorer on this patient; absent for cribs and days without a census. */
  onOpenClinicalExplorer?: () => void;
  onClose: () => void;
}

/** Text actions of the drawer header: the shared compact outline button, kept on one 28 px row. */
const HEADER_TEXT_BUTTON = buttonClassName('outline', 'xs', 'shrink-0 gap-1 px-1.5');

type PanelTab = 'evolutions' | 'indications' | 'care' | 'antecedents';
type EvolutionView = 'notes' | 'handoffs';

const PROFESSION_TABS: { key: EvolutionProfession; label: string; empty: string }[] = [
  { key: 'medical', label: 'Médico', empty: 'Sin registros médicos en los últimos 14 días.' },
  {
    key: 'nursing',
    label: 'Enfermería',
    empty: 'Sin registros de enfermería en los últimos 14 días.',
  },
  {
    key: 'other',
    label: 'Otros',
    empty: 'Sin evoluciones de otros profesionales en los últimos 14 días.',
  },
];

export const ClinicalPanelDrawer: React.FC<ClinicalPanelDrawerProps> = ({
  bedId,
  patientName,
  patientRun = '',
  patientDocumentType,
  patientAge,
  diagnosis,
  clinicalEpisodeId,
  admissionDate,
  censusDate,
  encounterRouteHint,
  canNavigatePrevious = false,
  canNavigateNext = false,
  onNavigatePrevious,
  onNavigateNext,
  onOpenHospitalizationReports,
  onOpenClinicalExplorer,
  onClose,
}) => {
  const [tab, setTab] = useState<PanelTab>('evolutions');
  const [profession, setProfession] = useState<EvolutionProfession>('medical');
  const [antecedentsEpisode, setAntecedentsEpisode] = useState<string | null>(null);
  const [evolutionView, setEvolutionView] = useState<EvolutionView>('notes');
  const [isDocumentManagerOpen, setIsDocumentManagerOpen] = useState(false);
  const { state, documentState, reload } = useClinicalPanelSnapshot(
    clinicalEpisodeId,
    isDocumentManagerOpen
  );
  const [isWide, setIsWide] = useState<boolean>(readClinicalPanelWidePreference);
  const drawerRef = useRef<HTMLDivElement>(null);

  const toggleWidth = (): void => {
    setIsWide(wide => {
      const next = !wide;
      writeClinicalPanelWidePreference(next);
      return next;
    });
  };

  useScrollLock(true);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const activeDialog = document.activeElement?.closest('[role="dialog"], [role="alertdialog"]');
      if (
        event.key === 'Escape' &&
        !isDocumentManagerOpen &&
        (!activeDialog || activeDialog === drawerRef.current)
      ) {
        event.stopPropagation();
        onClose();
        return;
      }

      if (
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        isDocumentManagerOpen
      ) {
        return;
      }
      if (activeDialog && activeDialog !== drawerRef.current) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
      ) {
        return;
      }
      if (event.key === 'ArrowLeft' && canNavigatePrevious && onNavigatePrevious) {
        event.preventDefault();
        onNavigatePrevious();
      } else if (event.key === 'ArrowRight' && canNavigateNext && onNavigateNext) {
        event.preventDefault();
        onNavigateNext();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [
    canNavigateNext,
    canNavigatePrevious,
    isDocumentManagerOpen,
    onClose,
    onNavigateNext,
    onNavigatePrevious,
  ]);

  // Move focus into the drawer on open and restore focus to the opener on close.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const openedDrawer = drawerRef.current;
    openedDrawer?.focus();
    return () => {
      const active = document.activeElement;
      if (opener?.isConnected && (active === document.body || openedDrawer?.contains(active))) {
        opener.focus();
      }
    };
  }, []);

  const panel = state.phase === 'ready' ? state.panel : null;
  const professionCount = (key: EvolutionProfession): number =>
    panel ? panel.evolutions.filter(e => e.profession === key).length : 0;
  const professionEntries = panel
    ? panel.evolutions.filter(entry => entry.profession === profession)
    : [];
  const visibleEvolutions = professionEntries.filter(entry => {
    if (profession === 'other') return true;
    return evolutionView === 'handoffs'
      ? entry.kind === 'shift-change'
      : entry.kind !== 'shift-change';
  });
  const latestVisibleEntry = visibleEvolutions.find(entry => !entry.crossedOut);

  const tabButton = (key: PanelTab, label: string, count: number | null): React.ReactElement => (
    <button
      type="button"
      onClick={() => {
        setTab(key);
        if (key === 'antecedents') setAntecedentsEpisode(clinicalEpisodeId);
      }}
      aria-label={count === null ? label : `${label} (${count})`}
      aria-pressed={tab === key}
      className={clsx(
        'min-w-0 flex-1 border-b-2 px-2 py-2 text-[12px] font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-teal-700',
        tab === key
          ? 'border-teal-600 font-semibold text-teal-700'
          : 'border-transparent text-slate-500 hover:text-slate-700'
      )}
    >
      {label}
      {count !== null && (
        <span className="ml-1 font-medium tabular-nums text-slate-400">{count}</span>
      )}
    </button>
  );

  return createPortal(
    <>
      <button
        type="button"
        aria-hidden
        tabIndex={-1}
        data-testid="clinical-panel-overlay"
        style={{ zIndex: LAYER_Z_INDEX.drawerBackdrop }}
        className="fixed inset-0 cursor-default bg-slate-900/30"
        onClick={onClose}
      />
      <aside
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-label={`Panel clínico de ${patientName}`}
        tabIndex={-1}
        data-testid={`clinical-panel-drawer-${bedId}`}
        style={{ zIndex: LAYER_Z_INDEX.drawer }}
        className={clsx(
          'clinical-panel-drawer fixed right-0 top-0 flex h-full max-w-full cursor-auto select-text flex-col border-l border-slate-200 bg-slate-50 shadow-lg focus:outline-none',
          isWide ? 'w-[680px]' : 'w-[460px]'
        )}
      >
        <header className="shrink-0 border-b border-slate-200 bg-white px-3 py-2">
          <ClinicalPanelHeading
            bedId={bedId}
            patientName={patientName}
            patientAge={patientAge}
            diagnosis={diagnosis}
            admissionDate={admissionDate}
            censusDate={censusDate}
            isWide={isWide}
            onToggleWidth={toggleWidth}
            onClose={onClose}
          />
          <div
            className="mt-1 flex items-center gap-1.5"
            role="group"
            aria-label="Accesos del paciente"
          >
            <RayenEncounterButton
              bedId={bedId}
              patientName={patientName}
              clinicalEpisodeId={clinicalEpisodeId}
              routeHint={encounterRouteHint}
            />
            <div className="flex shrink-0 items-center rounded-md border border-slate-200 bg-slate-50 p-0.5">
              <button
                type="button"
                onClick={onNavigatePrevious}
                disabled={!canNavigatePrevious}
                className="inline-flex size-7 items-center justify-center rounded text-slate-500 hover:bg-white hover:text-medical-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 disabled:cursor-not-allowed disabled:text-slate-300"
                title="Paciente anterior (Alt + ←)"
                aria-label="Ir al paciente anterior"
              >
                <ChevronLeft size={15} />
              </button>
              <button
                type="button"
                onClick={onNavigateNext}
                disabled={!canNavigateNext}
                className="inline-flex size-7 items-center justify-center rounded text-slate-500 hover:bg-white hover:text-medical-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 disabled:cursor-not-allowed disabled:text-slate-300"
                title="Paciente siguiente (Alt + →)"
                aria-label="Ir al paciente siguiente"
              >
                <ChevronRight size={15} />
              </button>
            </div>
            <button
              type="button"
              onClick={onOpenHospitalizationReports}
              className={HEADER_TEXT_BUTTON}
              title="Informes de hospitalización"
              aria-label={`Abrir informes de hospitalización de ${patientName}`}
            >
              <FileDown size={14} aria-hidden="true" />
              <span>Informes</span>
            </button>
            {onOpenClinicalExplorer && (
              <button
                type="button"
                onClick={onOpenClinicalExplorer}
                className={HEADER_TEXT_BUTTON}
                title="Explorador clínico (experimental)"
                aria-label={`Abrir explorador clínico de ${patientName}`}
              >
                <Compass size={14} aria-hidden="true" />
                <span>Explorador</span>
              </button>
            )}
            <PatientDocumentManagerButton
              patientName={patientName}
              loading={documentState.phase === 'loading'}
              count={documentState.phase === 'ready' ? documentState.documents.length : null}
              onOpen={() => setIsDocumentManagerOpen(true)}
            />
            <button
              type="button"
              onClick={reload}
              disabled={state.phase === 'loading'}
              className="disabled:cursor-wait disabled:opacity-50 ml-auto inline-flex size-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
              title="Actualizar desde Ficha Médico"
              aria-label="Actualizar panel clínico"
            >
              <RefreshCw size={14} />
            </button>
          </div>
        </header>

        <nav
          aria-label="Secciones clínicas"
          className="flex shrink-0 border-b border-slate-200 bg-white px-2"
        >
          {tabButton('evolutions', 'Evoluciones', panel ? panel.evolutions.length : null)}
          {tabButton(
            'indications',
            'Indicaciones',
            panel
              ? panel.indicationDays.reduce(
                  (sum, day) => sum + day.active.length + day.suspended.length,
                  0
                )
              : null
          )}
          {tabButton(
            'care',
            'Cuidados',
            panel ? panel.careDays.reduce((sum, day) => sum + day.actions.length, 0) : null
          )}
          {tabButton('antecedents', 'Antecedentes', null)}
        </nav>

        {tab === 'evolutions' && (
          <ClinicalPanelProfessionTabs
            selected={profession}
            onSelect={setProfession}
            count={professionCount}
            view={evolutionView}
            onViewChange={setEvolutionView}
            notesCount={professionEntries.filter(entry => entry.kind !== 'shift-change').length}
            handoffsCount={professionEntries.filter(entry => entry.kind === 'shift-change').length}
          >
            <ClinicalPanelHistoryPrintButton
              patientName={patientName}
              patientRun={patientRun}
              patientDocumentType={patientDocumentType}
              clinicalEpisodeId={clinicalEpisodeId}
              admissionDate={admissionDate}
              censusDate={censusDate}
            />
          </ClinicalPanelProfessionTabs>
        )}

        <div
          data-testid="clinical-panel-content"
          className="min-h-0 flex-1 cursor-text select-text space-y-2 overflow-y-auto overscroll-contain break-words bg-white p-3"
        >
          {state.phase === 'loading' && tab !== 'antecedents' && <ClinicalPanelLoadingContent />}
          {state.phase === 'error' && tab !== 'antecedents' && (
            <ClinicalPanelUnavailable message={state.message} onRetry={reload} />
          )}

          {(tab === 'antecedents' || antecedentsEpisode === clinicalEpisodeId) && (
            <div className={tab === 'antecedents' ? '' : 'hidden'}>
              <React.Suspense
                fallback={
                  <p role="status" className="py-8 text-center text-xs text-slate-500">
                    Cargando antecedentes…
                  </p>
                }
              >
                <ClinicalPanelAntecedents
                  key={clinicalEpisodeId}
                  clinicalEpisodeId={clinicalEpisodeId}
                  isActive={tab === 'antecedents'}
                />
              </React.Suspense>
            </div>
          )}
          {state.phase === 'ready' && tab === 'evolutions' && (
            <>
              {visibleEvolutions.length === 0 && (
                <p className="py-10 text-center text-[12px] italic text-slate-400">
                  {evolutionView === 'handoffs' && profession !== 'other'
                    ? `Sin entregas de turno de ${profession === 'medical' ? 'medicina' : 'enfermería'} en los últimos 14 días.`
                    : PROFESSION_TABS.find(p => p.key === profession)?.empty}
                </p>
              )}
              {visibleEvolutions.length > 0 && (
                <div className="divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200 bg-white">
                  {visibleEvolutions.map(entry => (
                    <EvolutionCard
                      key={`${entry.kind}-${entry.id}`}
                      entry={entry}
                      isLatest={entry === latestVisibleEntry}
                    />
                  ))}
                </div>
              )}
            </>
          )}

          {state.phase === 'ready' && tab === 'indications' && (
            <>
              <ClinicalPanelPrescriptionButton
                key={clinicalEpisodeId}
                clinicalEpisodeId={clinicalEpisodeId}
              />
              {panel && panel.indicationDays.length === 0 && (
                <p className="py-10 text-center text-[12px] italic text-slate-400">
                  Sin indicaciones en los últimos 14 días.
                </p>
              )}
              {panel?.indicationDays.map(day => (
                <IndicationDayCard key={day.day} day={day} />
              ))}
            </>
          )}

          {state.phase === 'ready' && tab === 'care' && (
            <>
              {panel && panel.careDays.length === 0 && (
                <p className="py-10 text-center text-[12px] italic text-slate-400">
                  Sin cuidados asignados registrados en el plan visible.
                </p>
              )}
              {panel?.careDays.map(day => (
                <CareDayCard key={day.day} day={day} />
              ))}
            </>
          )}
        </div>
      </aside>
      {isDocumentManagerOpen && (
        <React.Suspense fallback={null}>
          <PatientDocumentManagerDialog
            patientName={patientName}
            clinicalEpisodeId={clinicalEpisodeId}
            documents={documentState.phase === 'ready' ? documentState.documents : null}
            error={documentState.phase === 'error' ? documentState.message : undefined}
            onClose={() => setIsDocumentManagerOpen(false)}
          />
        </React.Suspense>
      )}
    </>,
    document.body
  );
};
