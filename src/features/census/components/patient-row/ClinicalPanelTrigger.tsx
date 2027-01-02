/**
 * ClinicalPanelTrigger — owns a patient's ClinicalPanelDrawer (evoluciones + indicaciones + cuidados
 * from Ficha Médico, live view). It has no button: the «Ficha clínica» access opens it through
 * `openClinicalPanel`, and its marker keeps the row's place for the drawer's ‹ › arrows. Rendered
 * only for synced patients — the panel is fetched by `clinicalEpisodeId`, which exists only after an
 * Eloísa sync.
 */

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ClinicalPanelHeading,
  clinicalPanelDrawerClass,
  clinicalPanelHeaderClass,
  readClinicalPanelWidePreference,
} from './ClinicalPanelHeading';

import {
  buildClinicalPanelKey,
  resolveClinicalPanelNavigation,
} from '@/features/census/controllers/clinicalPanelNavigationController';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';
import { createRecoverablePanel, PanelModuleRetry } from './RecoverableClinicalPanelModule';
import { DeferredHospitalizationReportsDialog } from '../DeferredHospitalizationReportsDialog';

// One owner across census rows (including clinical cribs), without caching clinical snapshots.
let activePanel: symbol | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const activate = (owner: symbol | null): void => {
  if (activePanel === owner) return;
  activePanel = owner;
  listeners.forEach(listener => listener());
};

export const useActiveClinicalPanel = (identity: string) => {
  const owner = useMemo(() => Symbol(identity), [identity]);
  // Boolean snapshots rerender only the old and new owners, not every census row.
  const isOpen = useSyncExternalStore(
    subscribe,
    () => activePanel === owner,
    () => false
  );
  const close = useCallback(() => {
    if (activePanel === owner) activate(null);
  }, [owner]);
  const open = useCallback(() => activate(owner), [owner]);
  useEffect(() => close, [close]);
  return { isOpen, open, close };
};

// Each mounted panel registers how to open it, so the «Accesos» ring and the drawer's
// previous/next arrows open a patient's panel without clicking a row button.
const openersByKey = new Map<string, () => void>();

export const useClinicalPanelOpener = (key: string | null, open: () => void): void => {
  useEffect(() => {
    if (!key) return;
    openersByKey.set(key, open);
    return () => {
      if (openersByKey.get(key) === open) openersByKey.delete(key);
    };
  }, [key, open]);
};

/** Opens the mounted panel registered under `key`; false when no row offers it. */
export const openClinicalPanel = (key: string): boolean => {
  const open = openersByKey.get(key);
  open?.();
  return Boolean(open);
};

const DeferredClinicalPanelDrawer = createRecoverablePanel(() =>
  import('./ClinicalPanelDrawer').then(module => module.ClinicalPanelDrawer)
);

export const preloadClinicalPanel = DeferredClinicalPanelDrawer.preload;

interface ClinicalPanelTriggerProps {
  bedId: string;
  triggerKey?: string;
  patientName: string;
  patientRun: string;
  patientAge?: string;
  patientDiagnosis?: string;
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
  heading: Pick<
    ClinicalPanelTriggerProps,
    | 'bedId'
    | 'patientName'
    | 'patientAge'
    | 'patientRun'
    | 'patientDocumentType'
    | 'admissionDate'
    | 'censusDate'
  >;
  onClose: () => void;
  onRetry?: () => void;
}> = ({ heading, onClose, onRetry }) => {
  const panelRef = useRef<HTMLElement>(null);
  const isWide = readClinicalPanelWidePreference();

  useEffect(() => {
    panelRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && panelRef.current?.contains(document.activeElement)) {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return createPortal(
    <>
      <button
        type="button"
        aria-hidden="true"
        tabIndex={-1}
        onClick={onClose}
        style={{ zIndex: LAYER_Z_INDEX.drawerBackdrop }}
        className="fixed inset-0 cursor-default bg-slate-900/30"
      />
      <aside
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={`${onRetry ? 'Panel clínico' : 'Abriendo panel clínico'} de ${heading.patientName}`}
        aria-busy={!onRetry}
        tabIndex={-1}
        data-testid="clinical-panel-module-loading"
        style={{ zIndex: LAYER_Z_INDEX.drawer }}
        className={clinicalPanelDrawerClass(isWide)}
      >
        <header className={clinicalPanelHeaderClass}>
          <ClinicalPanelHeading {...heading} isWide={isWide} onClose={onClose} />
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
  patientDiagnosis,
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
  const closeAndRestoreFocus = useCallback(() => {
    close();
    focusOpener(triggerRef.current);
  }, [close]);
  if (!canOpen) return null;
  const heading = {
    bedId,
    patientName,
    patientRun,
    patientDocumentType,
    patientAge,
    admissionDate,
    censusDate,
  };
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
        <DeferredClinicalPanelDrawer
          fallback={retry => (
            <ClinicalPanelImportFallback
              heading={heading}
              onClose={closeAndRestoreFocus}
              onRetry={retry}
            />
          )}
          render={DrawerModule => (
            <DrawerModule
              {...{
                ...heading,
                patientDiagnosis,
                clinicalEpisodeId: episode,
                encounterRouteHint,
                onNavigatePrevious: navigation.previous
                  ? () => navigatePanel('previous')
                  : undefined,
                onNavigateNext: navigation.next ? () => navigatePanel('next') : undefined,
                onOpenHospitalizationReports: () => setAreReportsOpen(true),
                onClose: closeAndRestoreFocus,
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
