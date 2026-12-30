/**
 * Panel lateral «Documentos» del censo: catálogo estático con formularios,
 * protocolos, infografías y herramientas que pueden usar el contexto del censo.
 */

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { Activity, FolderOpen, Search, X } from 'lucide-react';
import { MinimizedFormDock } from '@/components/shared/MinimizedFormDock';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';
import { useScrollLock } from '@/hooks/useScrollLock';
import {
  CLINICAL_LIBRARY_ENTRIES,
  LIBRARY_CATEGORIES,
  getLibraryEntriesForMode,
} from '../domain/libraryCatalog';
import type {
  LibraryDocumentEntry,
  LibraryMode,
  LibraryPatientOption,
  LibraryToolId,
} from '../domain/libraryCatalogTypes';
import { filterLibraryEntries, type LibraryCategoryFilter } from '../domain/librarySearch';
import { printLibraryDocument } from '../services/libraryDocumentActions';
import { LibraryEntryList } from './LibraryEntryList';
import {
  loadGlycemiaLogTool,
  loadMedifTool,
  loadPharmacyTool,
  TOOL_REGISTRY,
} from './toolRegistry';
import type { ClinicalFormId } from '../domain/forms/clinicalFormTypes';

const loadClinicalFormTool = () => import('./tools/ClinicalFormTool');
const ClinicalFormTool = lazyWithRetry(() =>
  loadClinicalFormTool().then(module => ({ default: module.ClinicalFormTool }))
);

// Both editors carry the shared guard, so closing an already open draft works offline.
const LibraryExitConfirmation = lazyWithRetry(() =>
  loadMedifTool().then(module => ({ default: module.LibraryExitConfirmation }))
);
const ClinicalFormExitConfirmation = lazyWithRetry(() =>
  loadClinicalFormTool().then(module => ({ default: module.LibraryExitConfirmation }))
);
const PharmacyExitConfirmation = lazyWithRetry(() =>
  loadPharmacyTool().then(module => ({ default: module.LibraryExitConfirmation }))
);

const GlycemiaExitConfirmation = lazyWithRetry(() =>
  loadGlycemiaLogTool().then(module => ({ default: module.LibraryExitConfirmation }))
);

export interface LibraryDocumentActions {
  print: (entry: LibraryDocumentEntry) => void;
}

const DEFAULT_DOCUMENT_ACTIONS: LibraryDocumentActions = {
  print: entry => {
    printLibraryDocument(entry.url);
  },
};

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea, [tabindex]:not([tabindex="-1"])';

interface ClinicalLibraryDrawerProps {
  mode?: LibraryMode;
  onClose: () => void;
  patients?: ReadonlyArray<LibraryPatientOption>;
  initialToolId?: LibraryToolId | null;
  documentActions?: LibraryDocumentActions;
  /** Incrementing token from the toolbar button restores a minimized drawer. */
  restoreSignal?: number;
  onMinimizedChange?: (minimized: boolean) => void;
}

const NO_PATIENTS: ReadonlyArray<LibraryPatientOption> = [];

export const ClinicalLibraryDrawer: React.FC<ClinicalLibraryDrawerProps> = ({
  mode = 'documents',
  onClose,
  patients = NO_PATIENTS,
  initialToolId = null,
  documentActions = DEFAULT_DOCUMENT_ACTIONS,
  restoreSignal = 0,
  onMinimizedChange,
}) => {
  const isIcuMode = mode === 'icu';
  const [query, setQuery] = useState('');
  const [medifDirty, setMedifDirty] = useState(false);
  const [pendingExit, setPendingExit] = useState<'back' | 'close' | null>(null);
  const [minimizedAtSignal, setMinimizedAtSignal] = useState<number | null>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const openerFocusRef = useRef<HTMLElement | null>(null);
  const onMinimizedChangeRef = useRef(onMinimizedChange);
  const [category, setCategory] = useState<LibraryCategoryFilter>('all');
  const [activeToolId, setActiveToolId] = useState<LibraryToolId | null>(initialToolId);
  const [activeFormId, setActiveFormId] = useState<ClinicalFormId | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const titleId = useId();
  const isGlycemiaTool = activeToolId === 'registro-glicemia';
  const isPharmacyTool = activeToolId === 'pharmacy-return' || activeToolId === 'pharmacy-disposal';
  const isMinimized =
    !isIcuMode &&
    minimizedAtSignal !== null &&
    minimizedAtSignal === restoreSignal &&
    Boolean(activeToolId || activeFormId);

  const modeEntries = useMemo(() => getLibraryEntriesForMode(mode), [mode]);
  const filtered = useMemo(
    () => (isIcuMode ? modeEntries : filterLibraryEntries(modeEntries, { query, category })),
    [isIcuMode, modeEntries, query, category]
  );

  // Escape y clic fuera retroceden un paso. Formularios con datos confirman antes de descartar.
  const requestExit = useCallback(
    (target: 'back' | 'close') => {
      if (
        (activeToolId === 'medif' ||
          activeToolId === 'clinical-checklists' ||
          activeToolId === 'transfer-cover' ||
          isPharmacyTool ||
          isGlycemiaTool ||
          activeFormId) &&
        medifDirty
      ) {
        previousFocus.current = document.activeElement as HTMLElement | null;
        setPendingExit(target);
        return;
      }
      if (target === 'back') {
        setActiveToolId(null);
        setActiveFormId(null);
      } else onClose();
    },
    [activeToolId, isPharmacyTool, isGlycemiaTool, activeFormId, medifDirty, onClose]
  );

  const dismiss = useCallback(() => {
    requestExit(activeToolId || activeFormId ? 'back' : 'close');
  }, [activeToolId, activeFormId, requestExit]);

  const cancelExit = (): void => {
    setPendingExit(null);
    requestAnimationFrame(() => previousFocus.current?.focus());
  };

  const onDrawerKeyDown = (event: React.KeyboardEvent<HTMLElement>): void => {
    if (event.defaultPrevented) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      if (pendingExit) cancelExit();
      else dismiss();
      return;
    }
    if (event.key !== 'Tab' || !drawerRef.current) return;
    const focusable = [
      ...drawerRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
    ].filter(
      element => !element.closest('[inert], [hidden], .hidden') && !element.matches(':disabled')
    );
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  useScrollLock(!isMinimized);

  useEffect(() => {
    onMinimizedChangeRef.current = onMinimizedChange;
  }, [onMinimizedChange]);

  useEffect(() => {
    onMinimizedChangeRef.current?.(isMinimized);
  }, [isMinimized]);

  const minimizeActiveView = useCallback(() => {
    setMinimizedAtSignal(restoreSignal);
  }, [restoreSignal]);

  const restoreMinimizedView = useCallback(() => {
    setMinimizedAtSignal(null);
    requestAnimationFrame(() => drawerRef.current?.focus());
  }, []);

  const closeMinimizedView = useCallback(() => {
    setMinimizedAtSignal(null);
    requestExit('close');
  }, [requestExit]);

  const minimizedTitle = useMemo(() => {
    const lookupId = activeFormId ?? activeToolId;
    if (!lookupId) return 'Formulario clínico';
    const match = CLINICAL_LIBRARY_ENTRIES.find(entry =>
      entry.kind === 'tool' ? entry.id === lookupId : entry.editorId === lookupId
    );
    return match?.title ?? 'Formulario clínico';
  }, [activeFormId, activeToolId]);

  useEffect(() => {
    openerFocusRef.current = document.activeElement as HTMLElement | null;
    const drawerNode = drawerRef.current;
    return () => {
      onMinimizedChangeRef.current?.(false);
      const opener = openerFocusRef.current;
      const active = document.activeElement;
      const focusWasMovedExternally =
        active instanceof HTMLElement &&
        active !== document.body &&
        (!drawerNode || !drawerNode.contains(active));
      if (!focusWasMovedExternally && opener?.isConnected) {
        opener.focus();
      }
    };
  }, []);

  useEffect(() => {
    if (isMinimized) return;
    (activeToolId || activeFormId || isIcuMode ? drawerRef.current : searchRef.current)?.focus();
  }, [activeToolId, activeFormId, isIcuMode, isMinimized]);

  const activeTool = activeToolId ? TOOL_REGISTRY[activeToolId] : null;
  const ExitConfirmation = isPharmacyTool
    ? PharmacyExitConfirmation
    : isGlycemiaTool
      ? GlycemiaExitConfirmation
      : activeFormId
        ? ClinicalFormExitConfirmation
        : LibraryExitConfirmation;
  const chips: ReadonlyArray<{ id: LibraryCategoryFilter; label: string }> = [
    { id: 'all', label: 'Todo' },
    ...LIBRARY_CATEGORIES.map(item => ({ id: item.id, label: item.label })),
  ];

  const dialogTitle = isIcuMode ? 'Calculadoras y apoyo UCI' : 'Documentos y herramientas';
  const closeAriaLabel = isIcuMode ? 'Cerrar calculadoras y apoyo UCI' : 'Cerrar documentos';
  const toolBackLabel = isIcuMode ? 'Volver a calculadoras' : 'Volver a la biblioteca';

  return createPortal(
    <>
      {!isMinimized && (
        <button
          type="button"
          aria-hidden
          tabIndex={-1}
          data-testid={isIcuMode ? 'clinical-icu-overlay' : 'clinical-library-overlay'}
          style={{ zIndex: LAYER_Z_INDEX.drawerBackdrop }}
          className="fixed inset-0 cursor-default bg-slate-900/30"
          onClick={() => {
            if (!pendingExit) dismiss();
          }}
        />
      )}
      <aside
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        hidden={isMinimized}
        inert={isMinimized || undefined}
        data-testid={isIcuMode ? 'clinical-icu-drawer' : 'clinical-library-drawer'}
        data-module="clinical-library"
        style={{ zIndex: LAYER_Z_INDEX.drawer }}
        onKeyDown={onDrawerKeyDown}
        className={clsx(
          'fixed right-0 top-0 flex h-full max-w-full flex-col border-l border-slate-200 bg-slate-50 shadow-xl focus:outline-none',
          isMinimized && 'hidden',
          activeToolId === 'medif' || isPharmacyTool || isGlycemiaTool || activeFormId
            ? 'w-[1180px]'
            : 'w-[500px]'
        )}
      >
        <h2 id={titleId} className="sr-only">
          {dialogTitle}
        </h2>
        {pendingExit && (
          <React.Suspense
            fallback={
              <button
                type="button"
                autoFocus
                onClick={cancelExit}
                className="m-4 text-sm text-medical-700"
              >
                Seguir editando
              </button>
            }
          >
            <ExitConfirmation
              title={
                activeToolId === 'clinical-checklists'
                  ? '¿Salir de la plantilla?'
                  : activeToolId === 'transfer-cover'
                    ? '¿Salir de la carátula de traslado?'
                    : isPharmacyTool
                      ? '¿Salir del acta de farmacia?'
                      : isGlycemiaTool
                        ? '¿Salir de la planilla de glicemia?'
                        : activeFormId
                          ? '¿Salir del formulario?'
                          : undefined
              }
              message={
                activeToolId === 'clinical-checklists'
                  ? 'Se descartarán los cambios de la plantilla que aún no has guardado.'
                  : activeToolId === 'transfer-cover'
                    ? 'Los datos ingresados en esta carátula se descartarán. Puedes imprimirla antes de salir.'
                    : isPharmacyTool
                      ? 'Los datos de esta acta se descartarán. Puedes seguir editando y descargar el PDF antes de salir.'
                      : isGlycemiaTool
                        ? 'Los datos de esta planilla se descartarán. Puedes imprimirla o guardarla como PDF antes de salir.'
                        : undefined
              }
              onCancel={cancelExit}
              onConfirm={() => {
                const target = pendingExit;
                setPendingExit(null);
                setMedifDirty(false);
                if (target === 'back') {
                  setActiveToolId(null);
                  setActiveFormId(null);
                } else onClose();
              }}
            />
          </React.Suspense>
        )}
        {!activeTool && !activeFormId && (
          <header className="shrink-0 border-b border-slate-200 bg-white px-4 pb-3 pt-3">
            <div className="flex items-center gap-2">
              <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-medical-50 text-medical-700">
                {isIcuMode ? (
                  <Activity size={18} aria-hidden="true" />
                ) : (
                  <FolderOpen size={18} aria-hidden="true" />
                )}
              </span>
              <p className="min-w-0 flex-1 truncate text-[15px] font-bold text-slate-800">
                {isIcuMode ? 'Calculadoras y apoyo UCI' : 'Documentos'}
              </p>
              <button
                type="button"
                onClick={onClose}
                aria-label={closeAriaLabel}
                title="Cerrar (Esc)"
                className={buttonClassName('ghost', 'icon', 'shrink-0')}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
            {!isIcuMode && (
              <>
                <div className="relative mt-2">
                  <Search
                    size={14}
                    className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400"
                    aria-hidden="true"
                  />
                  <input
                    ref={searchRef}
                    type="search"
                    value={query}
                    onChange={event => setQuery(event.target.value)}
                    placeholder="Buscar"
                    aria-label="Buscar en documentos y herramientas"
                    autoComplete="off"
                    className="hhr-field appearance-none pl-8 pr-12 [&::-webkit-search-cancel-button]:hidden"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => {
                        setQuery('');
                        searchRef.current?.focus();
                      }}
                      aria-label="Limpiar búsqueda"
                      className={buttonClassName(
                        'ghost',
                        'icon',
                        'absolute right-0 top-1/2 -translate-y-1/2'
                      )}
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  )}
                </div>
                <div
                  className="mt-2 flex gap-1 overflow-x-auto pb-0.5"
                  role="group"
                  aria-label="Categorías"
                >
                  {chips.map(chip => (
                    <button
                      key={chip.id}
                      type="button"
                      aria-pressed={category === chip.id}
                      onClick={() => setCategory(chip.id)}
                      className={clsx(
                        buttonClassName('ghost', 'sm', 'shrink-0'),
                        category === chip.id
                          ? 'border-medical-200 bg-medical-50 text-medical-800'
                          : 'border-transparent text-slate-500 hover:bg-slate-50 hover:text-slate-800'
                      )}
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </header>
        )}

        <div
          data-testid="clinical-library-content"
          hidden={Boolean(pendingExit)}
          inert={Boolean(pendingExit)}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3"
        >
          {activeFormId ? (
            <ErrorBoundary
              resetKeys={[activeFormId]}
              fallbackRender={({ resetErrorBoundary }) => (
                <div className="flex flex-col items-center justify-center gap-3 p-6 text-center">
                  <p className="text-sm font-medium text-slate-700">
                    No se pudo cargar este formulario.
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={resetErrorBoundary}
                      className={buttonClassName('primary', 'sm')}
                    >
                      Reintentar
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMedifDirty(false);
                        setActiveFormId(null);
                      }}
                      className={buttonClassName('outline', 'sm')}
                    >
                      Volver
                    </button>
                  </div>
                </div>
              )}
            >
              <React.Suspense
                fallback={
                  <p role="status" className="p-4 text-sm text-slate-500">
                    Cargando formulario…
                  </p>
                }
              >
                <ClinicalFormTool
                  formId={activeFormId}
                  onFormChange={setActiveFormId}
                  onBack={() => requestExit('back')}
                  onClose={() => requestExit('close')}
                  onMinimize={minimizeActiveView}
                  onDirtyChange={setMedifDirty}
                />
              </React.Suspense>
            </ErrorBoundary>
          ) : activeTool ? (
            <ErrorBoundary
              resetKeys={[activeToolId]}
              fallbackRender={({ resetErrorBoundary }) => (
                <div className="flex flex-col items-center justify-center gap-3 p-6 text-center">
                  <p className="text-sm font-medium text-slate-700">
                    No se pudo cargar esta herramienta clínica.
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={resetErrorBoundary}
                      className={buttonClassName('primary', 'sm')}
                    >
                      Reintentar
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMedifDirty(false);
                        setActiveToolId(null);
                      }}
                      className={buttonClassName('outline', 'sm')}
                    >
                      Volver
                    </button>
                  </div>
                </div>
              )}
            >
              <React.Suspense
                fallback={
                  <p role="status" className="p-4 text-sm text-slate-500">
                    Cargando formulario…
                  </p>
                }
              >
                <activeTool.Component
                  onBack={() => requestExit('back')}
                  onClose={() => requestExit('close')}
                  onMinimize={isIcuMode ? undefined : minimizeActiveView}
                  backLabel={toolBackLabel}
                  closeLabel={closeAriaLabel}
                  patients={isIcuMode ? NO_PATIENTS : patients}
                  onDirtyChange={setMedifDirty}
                />
              </React.Suspense>
            </ErrorBoundary>
          ) : (
            <LibraryEntryList
              entries={filtered}
              category={category}
              query={isIcuMode ? '' : query}
              flat={isIcuMode}
              emptyMessage={
                isIcuMode
                  ? 'No hay calculadoras o herramientas visibles.'
                  : 'No hay documentos disponibles.'
              }
              onOpenTool={setActiveToolId}
              onPrintDocument={documentActions.print}
              onFillDocument={entry => {
                setMedifDirty(false);
                if (entry.editorId === 'medif') setActiveToolId('medif');
                else if (
                  entry.editorId === 'pharmacy-return' ||
                  entry.editorId === 'pharmacy-disposal' ||
                  entry.editorId === 'registro-glicemia'
                )
                  setActiveToolId(entry.editorId);
                else if (entry.editorId) setActiveFormId(entry.editorId);
              }}
            />
          )}
        </div>
      </aside>
      {isMinimized && (
        <MinimizedFormDock
          title={minimizedTitle}
          dirty={medifDirty}
          onRestore={restoreMinimizedView}
          onClose={closeMinimizedView}
          testId="clinical-library-minimized-dock"
        />
      )}
    </>,
    document.body
  );
};
