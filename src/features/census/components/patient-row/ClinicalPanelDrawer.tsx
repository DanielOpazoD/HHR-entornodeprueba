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

import React, { useEffect, useState } from 'react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { RefreshCw } from 'lucide-react';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';
import { useBaseModalLifecycle } from '@/hooks/useBaseModalLifecycle';
import { CareDayCard, EvolutionCard, IndicationDayCard } from './ClinicalPanelSections';
import { ClinicalPanelHistoryPrintButton } from './ClinicalPanelHistoryPrintButton';
import { ClinicalPanelHeading } from './ClinicalPanelHeading';
import { RayenEncounterButton } from './RayenEncounterButton';
import { PatientDocumentManagerButton } from './PatientDocumentManagerButton';
import { useClinicalPanelSnapshot } from './useClinicalPanelSnapshot';
import {
  getLatestRayenExtensionVersion,
  requestRayenExtensionHealth,
} from '@/features/rayen-import/clinical-panel';
import { ClinicalPanelUnavailable } from './ClinicalPanelUnavailable';
import { ClinicalPanelPrescriptionButton } from './ClinicalPanelPrescriptionButton';
import { ClinicalPanelProfessionTabs, type EvolutionFilter } from './ClinicalPanelProfessionTabs';
import {
  clinicalPanelDrawerClass,
  clinicalPanelHeaderClass,
  readClinicalPanelWidePreference,
  writeClinicalPanelWidePreference,
} from './clinicalPanelWidthPreference';

/** Static placeholders occupy the same reading area as the first clinical notes. */
const ClinicalPanelLoadingContent: React.FC = () => (
  <div role="status" aria-busy="true" data-testid="clinical-panel-loading-content">
    <span className="sr-only">Consultando Ficha Médico…</span>
    <div
      aria-hidden="true"
      className="divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200 bg-white"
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
  clinicalEpisodeId: string;
  admissionDate?: string;
  censusDate?: string;
  encounterRouteHint?: 'medical' | 'nurse';
  onNavigatePrevious?: () => void;
  onNavigateNext?: () => void;
  onOpenHospitalizationReports: () => void;
  onClose: () => void;
}

type PanelTab = 'evolutions' | 'indications' | 'care' | 'antecedents';

const EMPTY_EVOLUTIONS: Record<EvolutionFilter, string> = {
  medical: 'Sin evoluciones médicas en los últimos 14 días.',
  nursing: 'Sin evoluciones de enfermería en los últimos 14 días.',
  other: 'Sin evoluciones de otros profesionales en los últimos 14 días.',
  handoffs: 'Sin entregas de turno en los últimos 14 días.',
};

export const ClinicalPanelDrawer: React.FC<ClinicalPanelDrawerProps> = ({
  bedId,
  patientName,
  patientRun = '',
  patientDocumentType,
  patientAge,
  clinicalEpisodeId,
  admissionDate,
  censusDate,
  encounterRouteHint,
  onNavigatePrevious,
  onNavigateNext,
  onOpenHospitalizationReports,
  onClose,
}) => {
  const [tab, setTab] = useState<PanelTab>('evolutions');
  const [evolutionFilter, setEvolutionFilter] = useState<EvolutionFilter>('medical');
  const [antecedentsEpisode, setAntecedentsEpisode] = useState<string | null>(null);
  const [isDocumentManagerOpen, setIsDocumentManagerOpen] = useState(false);
  const { state, documentState, isRefreshing, refreshError, loadedAt, reload } =
    useClinicalPanelSnapshot(clinicalEpisodeId, isDocumentManagerOpen);
  const [isWide, setIsWide] = useState<boolean>(readClinicalPanelWidePreference);
  const { modalRef: drawerRef } = useBaseModalLifecycle<HTMLElement>({
    isOpen: true,
    onClose,
    closeOnEscape: !isDocumentManagerOpen,
  });

  const toggleWidth = (): void => {
    setIsWide(wide => {
      const next = !wide;
      writeClinicalPanelWidePreference(next);
      return next;
    });
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const activeDialog = document.activeElement?.closest('[role="dialog"], [role="alertdialog"]');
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
      if (event.key === 'ArrowLeft' && onNavigatePrevious) {
        event.preventDefault();
        onNavigatePrevious();
      } else if (event.key === 'ArrowRight' && onNavigateNext) {
        event.preventDefault();
        onNavigateNext();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [drawerRef, isDocumentManagerOpen, onNavigateNext, onNavigatePrevious]);

  const panel = state.phase === 'ready' ? state.panel : null;
  const effectiveTab =
    tab === 'care' && (!panel || panel.careDays.length === 0) ? 'evolutions' : tab;
  // Only a successful read can confirm that the previous selection is no longer available.
  if (panel && tab !== effectiveTab) setTab(effectiveTab);

  const entriesForFilter = (filter: EvolutionFilter) =>
    panel
      ? panel.evolutions.filter(entry =>
          filter === 'handoffs'
            ? entry.kind === 'shift-change'
            : entry.kind !== 'shift-change' && entry.profession === filter
        )
      : [];
  const evolutionFilterCount = (filter: EvolutionFilter): number => entriesForFilter(filter).length;
  const visibleEvolutions = entriesForFilter(evolutionFilter);
  const latestVisibleEntry = visibleEvolutions.find(entry => !entry.crossedOut);

  // Discover extension version on read-only/specialist views where RayenImportButton is not mounted.
  useEffect(() => {
    if (getLatestRayenExtensionVersion() !== null) return undefined;
    const controller = new AbortController();
    void requestRayenExtensionHealth(2_000, { signal: controller.signal });
    return () => controller.abort();
  }, []);

  const tabButton = (key: PanelTab, label: string, count: number | null): React.ReactElement => (
    <button
      type="button"
      onClick={() => {
        setTab(key);
        if (key === 'antecedents') setAntecedentsEpisode(clinicalEpisodeId);
      }}
      aria-label={count === null ? label : `${label} (${count})`}
      aria-pressed={effectiveTab === key}
      className={clsx(
        'flex-auto whitespace-nowrap border-b-2 px-1 py-1.5 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-teal-700',
        effectiveTab === key
          ? 'border-teal-700 font-semibold text-teal-800'
          : 'border-transparent text-slate-600 hover:bg-slate-50 hover:text-slate-800'
      )}
    >
      {label}
      {count !== null && count > 0 && (
        <span className="ml-1 hidden font-medium tabular-nums text-slate-500 sm:inline">
          {count}
        </span>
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
        className="fixed inset-0 cursor-default bg-slate-900/25 backdrop-blur-[1.5px]"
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
        className={clinicalPanelDrawerClass(isWide)}
      >
        <header className={clinicalPanelHeaderClass}>
          <ClinicalPanelHeading
            bedId={bedId}
            patientName={patientName}
            patientAge={patientAge}
            patientRun={patientRun}
            patientDocumentType={patientDocumentType}
            admissionDate={admissionDate}
            censusDate={censusDate}
            isWide={isWide}
            onNavigatePrevious={onNavigatePrevious}
            onNavigateNext={onNavigateNext}
            onToggleWidth={toggleWidth}
            onClose={onClose}
          />
          <div
            className="ml-auto flex items-center gap-0.5"
            role="group"
            aria-label="Accesos del paciente"
          >
            <RayenEncounterButton
              bedId={bedId}
              patientName={patientName}
              clinicalEpisodeId={clinicalEpisodeId}
              routeHint={encounterRouteHint}
            />
            <button
              type="button"
              onClick={onOpenHospitalizationReports}
              className={buttonClassName('ghost', 'xs', 'px-1')}
              title="Informes de hospitalización"
              aria-label={`Abrir informes de hospitalización de ${patientName}`}
            >
              <span>Informes</span>
            </button>
            <PatientDocumentManagerButton
              patientName={patientName}
              loading={documentState.phase === 'loading'}
              count={documentState.phase === 'ready' ? documentState.documents.length : null}
              onOpen={() => setIsDocumentManagerOpen(true)}
            />
            {loadedAt && !isRefreshing && (
              <span
                data-testid="clinical-panel-loaded-at"
                className="hidden select-none px-1 text-[10px] font-medium tabular-nums text-slate-400 sm:inline"
                title={`Última lectura desde Ficha Médico: ${loadedAt} (hora Rapa Nui)`}
              >
                {loadedAt}
              </span>
            )}
            <button
              type="button"
              onClick={reload}
              disabled={state.phase === 'loading' || isRefreshing}
              className="disabled:cursor-wait disabled:opacity-50 inline-flex size-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
              title={
                loadedAt
                  ? `Última lectura ${loadedAt} · Actualizar desde Ficha Médico`
                  : 'Actualizar desde Ficha Médico'
              }
              aria-label="Actualizar panel clínico"
            >
              <RefreshCw size={14} className={isRefreshing ? 'animate-spin' : undefined} />
            </button>
          </div>
        </header>

        <nav
          aria-label="Secciones clínicas"
          className="flex shrink-0 flex-wrap border-b border-slate-200 bg-white"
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
          {panel &&
            panel.careDays.length > 0 &&
            tabButton(
              'care',
              'Cuidados',
              panel.careDays.reduce((sum, day) => sum + day.actions.length, 0)
            )}
          {tabButton('antecedents', 'Antecedentes', null)}
        </nav>

        {effectiveTab === 'evolutions' && (
          <ClinicalPanelProfessionTabs
            selected={evolutionFilter}
            onSelect={setEvolutionFilter}
            count={evolutionFilterCount}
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
          role="region"
          aria-label="Contenido de la ficha"
          tabIndex={0}
          className={clsx(
            'min-h-0 flex-1 cursor-text select-text overflow-y-auto overscroll-contain break-words focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-teal-700',
            effectiveTab === 'evolutions' && panel ? 'bg-white' : 'space-y-2 bg-slate-50 p-1.5'
          )}
        >
          {state.phase === 'loading' && effectiveTab !== 'antecedents' && (
            <ClinicalPanelLoadingContent />
          )}
          {state.phase === 'error' && effectiveTab !== 'antecedents' && (
            <ClinicalPanelUnavailable message={state.message} onRetry={reload} />
          )}
          {state.phase === 'ready' && refreshError && effectiveTab !== 'antecedents' && (
            <div
              role="status"
              className={clsx(
                'flex items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-xs text-amber-800',
                effectiveTab === 'evolutions' && 'm-1.5'
              )}
            >
              <span>{refreshError} Se conservan los últimos datos cargados.</span>
              <button
                type="button"
                onClick={reload}
                className={buttonClassName(
                  'ghost',
                  'xs',
                  'shrink-0 text-amber-900 hover:bg-amber-100'
                )}
              >
                Reintentar
              </button>
            </div>
          )}

          {(effectiveTab === 'antecedents' || antecedentsEpisode === clinicalEpisodeId) && (
            <div className={effectiveTab === 'antecedents' ? '' : 'hidden'}>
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
                  isActive={effectiveTab === 'antecedents'}
                />
              </React.Suspense>
            </div>
          )}
          {state.phase === 'ready' &&
            effectiveTab === 'evolutions' &&
            (visibleEvolutions.length === 0 ? (
              <p className="py-10 text-center text-[13px] italic text-slate-600">
                {EMPTY_EVOLUTIONS[evolutionFilter]}
              </p>
            ) : (
              visibleEvolutions.map(entry => (
                <EvolutionCard
                  key={`${entry.kind}-${entry.id}`}
                  entry={entry}
                  compact
                  isLatest={entry === latestVisibleEntry}
                />
              ))
            ))}

          {state.phase === 'ready' && effectiveTab === 'indications' && (
            <>
              <ClinicalPanelPrescriptionButton
                key={clinicalEpisodeId}
                clinicalEpisodeId={clinicalEpisodeId}
              />
              {panel && panel.indicationDays.length === 0 && (
                <p className="py-10 text-center text-[13px] italic text-slate-600">
                  Sin indicaciones en los últimos 14 días.
                </p>
              )}
              {panel?.indicationDays.map(day => (
                <IndicationDayCard key={day.day} day={day} />
              ))}
            </>
          )}

          {effectiveTab === 'care' &&
            panel?.careDays.map(day => <CareDayCard key={day.day} day={day} />)}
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
