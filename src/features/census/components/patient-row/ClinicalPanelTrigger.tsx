/**
 * ClinicalPanelTrigger — owns a patient's ClinicalPanelDrawer (evoluciones + indicaciones + cuidados
 * from Ficha Médico, live view). It has no button: the «Ficha clínica» access opens it through
 * `openClinicalPanel`, and its marker keeps the row's place for the drawer's ‹ › arrows. Rendered
 * only for synced patients — the panel is fetched by `clinicalEpisodeId`, which exists only after an
 * Eloísa sync.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

import {
  buildClinicalPanelKey,
  resolveClinicalPanelNavigation,
} from '@/features/census/controllers/clinicalPanelNavigationController';
import { canExploreClinicalPatient } from '@/features/census/controllers/clinicalExplorerController';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';
import {
  openClinicalPanel,
  useActiveClinicalPanel,
  useClinicalPanelOpener,
} from './useActiveClinicalPanel';
import { openClinicalExplorer } from '../clinical-explorer/clinicalExplorerStore';
import { RecoverableClinicalPanelModule, PanelModuleRetry } from './RecoverableClinicalPanelModule';
import { DeferredHospitalizationReportsDialog } from '../DeferredHospitalizationReportsDialog';
import { readClinicalPanelWidePreference } from './clinicalPanelWidthPreference';

const loadDrawer = () =>
  import('./ClinicalPanelDrawer').then(module => ({ default: module.ClinicalPanelDrawer }));

let DrawerModule = React.lazy(loadDrawer);
const resetDrawerModule = () => {
  DrawerModule = React.lazy(loadDrawer);
};

interface ClinicalPanelTriggerProps {
  bedId: string;
  triggerKey?: string;
  patientName: string;
  patientRun: string;
  patientAge?: string;
  diagnosis?: string;
  patientDocumentType?: 'RUT' | 'Pasaporte';
  clinicalEpisodeId?: string;
  encounterRouteHint?: 'medical' | 'nurse';
  admissionDate?: string;
  censusDate?: string;
}

/** The marker sits in the row's «Accesos» cell; focus goes back to its «Accesos» button. */
const focusOpener = (marker: HTMLElement | null): void => {
  marker
    ?.closest('td')
    ?.querySelector<HTMLButtonElement>('button[data-clinical-access="menu"]')
    ?.focus();
};

/** Occupies the drawer while its deferred code loads, so the first click has immediate feedback. */
const ClinicalPanelImportFallback: React.FC<{
  bedId: string;
  patientName: string;
  openerRef: React.RefObject<HTMLSpanElement | null>;
  onClose: () => void;
  onRetry?: () => void;
}> = ({ bedId, patientName, openerRef, onClose, onRetry }) => {
  const panelRef = useRef<HTMLElement>(null);

  const closeAndRestoreFocus = (): void => {
    onClose();
    focusOpener(openerRef.current);
  };

  useEffect(() => {
    panelRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && panelRef.current?.contains(document.activeElement)) {
        event.stopPropagation();
        onClose();
        focusOpener(openerRef.current);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose, openerRef]);

  return createPortal(
    <>
      <button
        type="button"
        aria-hidden="true"
        tabIndex={-1}
        onClick={closeAndRestoreFocus}
        style={{ zIndex: LAYER_Z_INDEX.drawerBackdrop }}
        className="fixed inset-0 cursor-default bg-slate-900/30"
      />
      <aside
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={`${onRetry ? 'Panel clínico' : 'Abriendo panel clínico'} de ${patientName}`}
        aria-busy={!onRetry}
        tabIndex={-1}
        data-testid="clinical-panel-module-loading"
        style={{ zIndex: LAYER_Z_INDEX.drawer }}
        className={`clinical-panel-drawer fixed right-0 top-0 flex h-full max-w-full flex-col border-l border-slate-200 bg-slate-50 shadow-xl focus:outline-none ${readClinicalPanelWidePreference() ? 'w-[680px]' : 'w-[460px]'}`}
      >
        <header className="flex shrink-0 items-start gap-2 border-b border-slate-200 bg-white px-3 py-2">
          <div className="min-w-0 flex-1">
            <h2 className="break-words text-[14px] font-semibold leading-snug text-slate-800">
              {patientName}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">Cama {bedId}</p>
          </div>
          <button
            type="button"
            onClick={closeAndRestoreFocus}
            aria-label="Cerrar panel clínico"
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
          >
            <X size={16} />
          </button>
        </header>
        <div
          className="flex shrink-0 gap-2 border-b border-slate-200 bg-slate-100 px-3 py-2"
          aria-hidden="true"
        >
          {[0, 1, 2, 3].map(index => (
            <span key={index} className="h-5 flex-1 rounded bg-slate-200" />
          ))}
        </div>
        <div className="flex-1 space-y-3 bg-white p-3">
          {onRetry ? (
            <PanelModuleRetry onRetry={onRetry} />
          ) : (
            <p className="text-xs text-slate-500">Abriendo ficha clínica…</p>
          )}
          <div aria-hidden="true" className="space-y-3">
            {[0, 1].map(index => (
              <div key={index} className="space-y-3 rounded-lg border border-slate-200 p-3">
                <div className="h-3 w-32 rounded bg-slate-100" />
                <div className="h-2.5 w-full rounded bg-slate-100" />
                <div className="h-2.5 w-5/6 rounded bg-slate-100" />
              </div>
            ))}
          </div>
        </div>
      </aside>
    </>,
    document.body
  );
};

export const ClinicalPanelTrigger: React.FC<ClinicalPanelTriggerProps> = ({
  bedId,
  triggerKey = bedId,
  patientName,
  patientRun,
  patientAge,
  diagnosis,
  patientDocumentType,
  clinicalEpisodeId,
  encounterRouteHint,
  admissionDate,
  censusDate,
}) => {
  const triggerRef = useRef<HTMLSpanElement>(null);
  const [areReportsOpen, setAreReportsOpen] = useState(false);
  const episode = (clinicalEpisodeId || '').trim();
  const { isOpen, open, close } = useActiveClinicalPanel(
    JSON.stringify([triggerKey, episode, patientRun, censusDate, patientName])
  );
  const canOpen = Boolean(episode && patientName.trim());
  const panelKey = buildClinicalPanelKey(bedId, episode);
  const openPanel = useCallback(() => {
    setAreReportsOpen(false);
    open();
  }, [open]);
  useClinicalPanelOpener(canOpen ? panelKey : null, openPanel);
  if (!canOpen) return null;
  const navigation = isOpen
    ? resolveClinicalPanelNavigation(document, panelKey)
    : { previous: null, next: null };

  const navigatePanel = (direction: 'previous' | 'next'): void => {
    const target = resolveClinicalPanelNavigation(document, panelKey)[direction];
    if (!target) return;
    close();
    openClinicalPanel(target);
  };

  return (
    <>
      <span ref={triggerRef} data-clinical-panel-key={panelKey} aria-hidden="true" />
      {isOpen && (
        <RecoverableClinicalPanelModule
          resetModule={resetDrawerModule}
          fallback={retry => (
            <ClinicalPanelImportFallback
              bedId={bedId}
              patientName={patientName}
              openerRef={triggerRef}
              onClose={close}
              onRetry={retry}
            />
          )}
          render={() => (
            <DrawerModule
              {...{
                bedId,
                patientName,
                patientRun,
                patientDocumentType,
                patientAge,
                diagnosis,
                clinicalEpisodeId: episode,
                admissionDate,
                censusDate,
                encounterRouteHint,
                canNavigatePrevious: navigation.previous !== null,
                canNavigateNext: navigation.next !== null,
                onNavigatePrevious: () => navigatePanel('previous'),
                onNavigateNext: () => navigatePanel('next'),
                onOpenHospitalizationReports: () => {
                  setAreReportsOpen(true);
                },
                // The explorer lists main rows with Chilean RUT + episode; cribs and passport holders
                // keep the drawer without a dead-end explorer trigger.
                onOpenClinicalExplorer:
                  censusDate &&
                  triggerKey === bedId &&
                  canExploreClinicalPatient({
                    patientName,
                    rut: patientRun,
                    documentType: patientDocumentType,
                    clinicalEpisodeId: episode,
                  } as Parameters<typeof canExploreClinicalPatient>[0])
                    ? () => {
                        close();
                        openClinicalExplorer({ censusDate, bedId });
                      }
                    : undefined,
                onClose: () => {
                  close();
                  focusOpener(triggerRef.current);
                },
              }}
            />
          )}
        />
      )}
      {isOpen && areReportsOpen && (
        <DeferredHospitalizationReportsDialog
          isOpen
          onClose={() => setAreReportsOpen(false)}
          patientName={patientName}
          patientRun={patientRun}
          patientDocumentType={patientDocumentType}
          currentEpisodeId={episode}
          admissionDate={admissionDate}
          censusDate={censusDate}
        />
      )}
    </>
  );
};
