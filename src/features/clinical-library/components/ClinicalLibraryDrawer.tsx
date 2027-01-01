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
import { Activity, Search, Settings, Star, X } from 'lucide-react';
import { MinimizedFormDock } from '@/components/shared/MinimizedFormDock';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';
import { useScrollLock } from '@/hooks/useScrollLock';
import { isIcuEntry } from '../domain/libraryCatalog';
import {
  buildDocumentDisplaySections,
  getAvailableDocumentGroupChips,
  type LibraryDocumentFilterId,
} from '../domain/libraryGroups';
import {
  filterVisibleLibraryEntries,
  isLibraryEntryVisible,
  resolveLibraryEntryIdForEditorOrTool,
  type ClinicalLibraryVisibilitySnapshot,
} from '../domain/libraryVisibility';
import type {
  LibraryDocumentEntry,
  LibraryMode,
  LibraryPatientOption,
  LibraryToolId,
} from '../domain/libraryCatalogTypes';
import { useLibraryDocuments } from '../hooks/useLibraryDocuments';
import { useLibraryFavorites } from '../hooks/useLibraryFavorites';
import { useLibraryVisibility } from '../hooks/useLibraryVisibility';
import { printLibraryDocument } from '../services/libraryDocumentActions';
import { LibraryEntryList } from './LibraryEntryList';
import type { DismissEditor } from './LibraryDocumentEditor';
import { LibraryVisibilitySettings } from './LibraryVisibilitySettings';
import {
  loadCnafSheetTool,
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

const CnafExitConfirmation = lazyWithRetry(() =>
  loadCnafSheetTool().then(module => ({ default: module.CnafExitConfirmation }))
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
  const [documentFilter, setDocumentFilter] = useState<LibraryDocumentFilterId>('all');
  const editorRef = useRef<DismissEditor>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [activeToolId, setActiveToolId] = useState<LibraryToolId | null>(initialToolId);
  const [activeFormId, setActiveFormId] = useState<ClinicalFormId | null>(null);
  const [evictionNotice, setEvictionNotice] = useState<string | null>(null);
  const medifDirtyRef = useRef(medifDirty);
  const activeToolIdRef = useRef(activeToolId);
  const activeFormIdRef = useRef(activeFormId);
  const activeToolBlockedRef = useRef(false);
  const activeFormBlockedRef = useRef(false);
  const lastOpenedRowRef = useRef<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const titleId = useId();

  const handleRemoteVisibility = useCallback((nextSnapshot: ClinicalLibraryVisibilitySnapshot) => {
    if (medifDirtyRef.current) return;
    const currentTool = activeToolIdRef.current;
    const currentForm = activeFormIdRef.current;
    if (
      activeToolBlockedRef.current ||
      (currentTool && !isLibraryEntryVisible(currentTool, nextSnapshot))
    ) {
      setActiveToolId(null);
      if (currentTool && !isLibraryEntryVisible(currentTool, nextSnapshot)) {
        setEvictionNotice('El elemento abierto fue ocultado por administración.');
      }
    }
    if (
      activeFormBlockedRef.current ||
      (currentForm && !isLibraryEntryVisible(currentForm, nextSnapshot))
    ) {
      setActiveFormId(null);
      if (currentForm && !isLibraryEntryVisible(currentForm, nextSnapshot)) {
        setEvictionNotice('El formulario abierto fue ocultado por administración.');
      }
    }
  }, []);

  const isMinimized =
    !isIcuMode &&
    minimizedAtSignal !== null &&
    minimizedAtSignal === restoreSignal &&
    Boolean(activeToolId || activeFormId);

  const libraryVisibility = useLibraryVisibility({
    enabled: !isMinimized,
    onRemoteSnapshot: handleRemoteVisibility,
  });
  const catalog = useLibraryDocuments(libraryVisibility, !isMinimized && !isIcuMode);
  const visibility = useMemo(
    () => ({
      ...libraryVisibility.snapshot,
      hiddenEntryIds: [...libraryVisibility.snapshot.hiddenEntryIds, ...catalog.removedIds],
    }),
    [catalog.removedIds, libraryVisibility.snapshot]
  );
  const favorites = useLibraryFavorites();
  const isShowingSettings = settingsOpen && libraryVisibility.canManage;

  const activeToolBlocked = Boolean(
    activeToolId && !medifDirty && !isLibraryEntryVisible(activeToolId, visibility)
  );
  const activeFormBlocked = Boolean(
    activeFormId && !medifDirty && !isLibraryEntryVisible(activeFormId, visibility)
  );

  useEffect(() => {
    medifDirtyRef.current = medifDirty;
    activeToolIdRef.current = activeToolId;
    activeFormIdRef.current = activeFormId;
    activeToolBlockedRef.current = activeToolBlocked;
    activeFormBlockedRef.current = activeFormBlocked;
  }, [activeFormBlocked, activeFormId, activeToolBlocked, activeToolId, medifDirty]);
  const effectiveActiveToolId = activeToolBlocked ? null : activeToolId;
  const effectiveActiveFormId = activeFormBlocked ? null : activeFormId;
  const isGlycemiaTool = effectiveActiveToolId === 'registro-glicemia';
  const isPharmacyTool =
    effectiveActiveToolId === 'pharmacy-return' || effectiveActiveToolId === 'pharmacy-disposal';

  const modeEntries = useMemo(
    () =>
      catalog.entries.filter(entry =>
        isIcuMode
          ? isIcuEntry(entry)
          : !isIcuEntry(entry) && !(entry.kind === 'document' && entry.uploaded?.hidden)
      ),
    [catalog.entries, isIcuMode]
  );
  const visibleModeEntries = useMemo(
    () => filterVisibleLibraryEntries(modeEntries, libraryVisibility.snapshot),
    [libraryVisibility.snapshot, modeEntries]
  );
  const availableGroupChips = useMemo(
    () => (isIcuMode ? [] : getAvailableDocumentGroupChips(visibleModeEntries)),
    [isIcuMode, visibleModeEntries]
  );
  const effectiveDocumentFilter: LibraryDocumentFilterId =
    documentFilter === 'all' ||
    documentFilter === 'favorites' ||
    availableGroupChips.some(group => group.id === documentFilter)
      ? documentFilter
      : 'all';
  const visibleFavoriteCount = useMemo(
    () =>
      isIcuMode
        ? 0
        : visibleModeEntries.filter(entry => favorites.favoriteIds.has(entry.id)).length,
    [favorites.favoriteIds, isIcuMode, visibleModeEntries]
  );
  const documentSections = useMemo(
    () =>
      isIcuMode
        ? []
        : buildDocumentDisplaySections(visibleModeEntries, {
            filter: effectiveDocumentFilter,
            query,
            favoriteIds: favorites.favoriteIds,
          }),
    [effectiveDocumentFilter, favorites.favoriteIds, isIcuMode, query, visibleModeEntries]
  );
  const bannerNotice =
    evictionNotice ??
    (activeToolBlocked || activeFormBlocked
      ? 'El elemento solicitado está oculto por administración.'
      : null) ??
    libraryVisibility.notice ??
    catalog.error;

  // Escape y clic fuera retroceden un paso. Formularios con datos confirman antes de descartar.
  const requestExit = useCallback(
    (target: 'back' | 'close') => {
      if (isShowingSettings) {
        if (editorRef.current) editorRef.current(target === 'close' ? onClose : undefined);
        else if (target === 'back') setSettingsOpen(false);
        else onClose();
        return;
      }
      if (
        (effectiveActiveToolId === 'medif' ||
          effectiveActiveToolId === 'registro-cnaf' ||
          effectiveActiveToolId === 'transfer-cover' ||
          isPharmacyTool ||
          isGlycemiaTool ||
          effectiveActiveFormId) &&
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
    [
      effectiveActiveToolId,
      isPharmacyTool,
      isGlycemiaTool,
      effectiveActiveFormId,
      isShowingSettings,
      medifDirty,
      onClose,
    ]
  );

  const dismiss = useCallback(() => {
    requestExit(
      effectiveActiveToolId || effectiveActiveFormId || isShowingSettings ? 'back' : 'close'
    );
  }, [effectiveActiveToolId, effectiveActiveFormId, isShowingSettings, requestExit]);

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
    const lookupId = effectiveActiveFormId ?? effectiveActiveToolId;
    if (!lookupId) return 'Formulario clínico';
    const match = catalog.entries.find(entry =>
      entry.kind === 'tool' ? entry.id === lookupId : entry.editorId === lookupId
    );
    return match?.title ?? 'Formulario clínico';
  }, [catalog.entries, effectiveActiveFormId, effectiveActiveToolId]);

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
    if (effectiveActiveToolId || effectiveActiveFormId || isShowingSettings) {
      drawerRef.current?.focus();
      return;
    }
    const lastId = lastOpenedRowRef.current;
    if (lastId && drawerRef.current) {
      lastOpenedRowRef.current = null;
      const escapedId = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(lastId) : lastId;
      const rowTarget = drawerRef.current.querySelector<HTMLElement>(
        `[data-testid="library-document-${escapedId}"] button, [data-testid="library-tool-${escapedId}"]`
      );
      if (rowTarget) {
        rowTarget.focus();
        return;
      }
    }
    (isIcuMode ? drawerRef.current : searchRef.current)?.focus();
  }, [effectiveActiveToolId, effectiveActiveFormId, isIcuMode, isMinimized, isShowingSettings]);

  const activeTool = effectiveActiveToolId ? TOOL_REGISTRY[effectiveActiveToolId] : null;
  const ExitConfirmation =
    effectiveActiveToolId === 'registro-cnaf'
      ? CnafExitConfirmation
      : isPharmacyTool
        ? PharmacyExitConfirmation
        : isGlycemiaTool
          ? GlycemiaExitConfirmation
          : effectiveActiveFormId
            ? ClinicalFormExitConfirmation
            : LibraryExitConfirmation;
  const chips: ReadonlyArray<{
    id: LibraryDocumentFilterId;
    label: string;
    isFavorites?: boolean;
  }> = [
    { id: 'all', label: 'Todo' },
    {
      id: 'favorites',
      label: visibleFavoriteCount > 0 ? `Favoritos (${visibleFavoriteCount})` : 'Favoritos',
      isFavorites: true,
    },
    ...availableGroupChips.map(group => ({ id: group.id, label: group.chipLabel })),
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
          effectiveActiveToolId === 'medif' ||
            isPharmacyTool ||
            isGlycemiaTool ||
            effectiveActiveFormId
            ? 'w-[1180px]'
            : effectiveActiveToolId === 'registro-cnaf'
              ? 'w-[900px]'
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
                effectiveActiveToolId === 'transfer-cover'
                  ? '¿Salir de la carátula de traslado?'
                  : isPharmacyTool
                    ? '¿Salir del acta de farmacia?'
                    : isGlycemiaTool
                      ? '¿Salir de la planilla de glicemia?'
                      : effectiveActiveFormId
                        ? '¿Salir del formulario?'
                        : undefined
              }
              message={
                effectiveActiveToolId === 'transfer-cover'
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
        {!activeTool && !effectiveActiveFormId && !isShowingSettings && (
          <header
            className={clsx(
              'shrink-0 border-b border-slate-200/90 bg-white',
              isIcuMode ? 'px-4 pb-2.5 pt-3' : 'px-3 py-1.5'
            )}
          >
            <div className="flex items-center gap-1.5">
              {isIcuMode && (
                <>
                  <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-medical-50 text-medical-700">
                    <Activity size={16} aria-hidden="true" />
                  </span>
                  <p className="min-w-0 flex-1 truncate text-[15px] font-bold text-slate-800">
                    Calculadoras y apoyo UCI
                  </p>
                </>
              )}
              {!isIcuMode && (
                <div className="relative min-w-0 flex-1">
                  <Search
                    size={15}
                    className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500"
                    aria-hidden="true"
                  />
                  <input
                    ref={searchRef}
                    type="search"
                    value={query}
                    onChange={event => setQuery(event.target.value)}
                    placeholder="Buscar documentos…"
                    aria-label="Buscar en documentos y herramientas"
                    autoComplete="off"
                    className="hhr-field appearance-none pl-8 pr-9 [&::-webkit-search-cancel-button]:hidden"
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
              )}
              {libraryVisibility.canManage && (
                <button
                  type="button"
                  onClick={() => setSettingsOpen(true)}
                  aria-label="Configurar visibilidad del hospital"
                  title="Configurar documentos y visibilidad"
                  data-testid="clinical-library-visibility-settings-trigger"
                  className={buttonClassName('ghost', 'icon', 'shrink-0')}
                >
                  <Settings size={16} aria-hidden="true" />
                </button>
              )}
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
              <div
                className="mt-1 flex flex-wrap items-center gap-0.5"
                role="group"
                aria-label="Categorías"
              >
                {chips.map(chip => (
                  <button
                    key={chip.id}
                    type="button"
                    aria-pressed={effectiveDocumentFilter === chip.id}
                    onClick={() => setDocumentFilter(chip.id)}
                    className={clsx(
                      'inline-flex items-center gap-1 rounded-md border px-1 py-1 text-xs font-medium leading-tight [@media(pointer:coarse)]:min-h-9 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-medical-500',
                      effectiveDocumentFilter === chip.id
                        ? 'border-medical-200 bg-medical-50 text-medical-800'
                        : 'border-transparent text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    )}
                  >
                    {chip.isFavorites && (
                      <Star
                        size={12}
                        aria-hidden="true"
                        className={
                          effectiveDocumentFilter === 'favorites' || visibleFavoriteCount > 0
                            ? 'fill-amber-400 text-amber-500'
                            : undefined
                        }
                      />
                    )}
                    {chip.label}
                  </button>
                ))}
              </div>
            )}
          </header>
        )}

        <div
          data-testid="clinical-library-content"
          hidden={Boolean(pendingExit)}
          inert={Boolean(pendingExit)}
          className={clsx(
            'min-h-0 flex-1 overflow-y-auto overscroll-contain px-3',
            !activeTool && !effectiveActiveFormId && !isShowingSettings && !isIcuMode
              ? 'py-1.5'
              : 'py-3'
          )}
        >
          {isShowingSettings ? (
            <LibraryVisibilitySettings
              key={
                libraryVisibility.scopeKey +
                (libraryVisibility.status === 'loading' ? ':loading' : '')
              }
              editorRef={editorRef}
              catalog={isIcuMode ? undefined : catalog}
              snapshot={libraryVisibility.snapshot}
              isOnline={libraryVisibility.isOnline}
              isMalformed={libraryVisibility.isMalformed}
              isLoading={libraryVisibility.status === 'loading'}
              onBack={() => requestExit('back')}
              onClose={() => requestExit('close')}
              onSave={libraryVisibility.save}
            />
          ) : effectiveActiveFormId ? (
            <ErrorBoundary
              resetKeys={[effectiveActiveFormId]}
              fallbackRender={({ resetErrorBoundary }) => (
                <div className="flex flex-col items-center justify-center gap-3 p-6 text-center">
                  <p className="text-sm font-medium text-slate-700">
                    No se pudo cargar este formulario.
                  </p>
                  <div className="flex items-center gap-1.5">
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
                  formId={effectiveActiveFormId}
                  hiddenEntryIds={visibility.hiddenEntryIds}
                  documentTitles={catalog.titles}
                  onFormChange={nextFormId => {
                    if (!isLibraryEntryVisible(nextFormId, visibility)) return;
                    setActiveFormId(nextFormId);
                  }}
                  onBack={() => requestExit('back')}
                  onClose={() => requestExit('close')}
                  onMinimize={minimizeActiveView}
                  onDirtyChange={setMedifDirty}
                />
              </React.Suspense>
            </ErrorBoundary>
          ) : activeTool ? (
            <ErrorBoundary
              resetKeys={[effectiveActiveToolId]}
              fallbackRender={({ resetErrorBoundary }) => (
                <div className="flex flex-col items-center justify-center gap-3 p-6 text-center">
                  <p className="text-sm font-medium text-slate-700">
                    No se pudo cargar esta herramienta clínica.
                  </p>
                  <div className="flex items-center gap-1.5">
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
                  documentTitle={
                    effectiveActiveToolId
                      ? catalog.titles.get(
                          resolveLibraryEntryIdForEditorOrTool(effectiveActiveToolId) ?? ''
                        )
                      : undefined
                  }
                  onBack={() => requestExit('back')}
                  onClose={() => requestExit('close')}
                  onMinimize={isIcuMode ? undefined : minimizeActiveView}
                  backLabel={toolBackLabel}
                  closeLabel={closeAriaLabel}
                  patients={isIcuMode ? NO_PATIENTS : patients}
                  hiddenScoreIds={libraryVisibility.snapshot.hiddenScoreIds}
                  onDirtyChange={setMedifDirty}
                />
              </React.Suspense>
            </ErrorBoundary>
          ) : (
            <>
              {bannerNotice && (
                <p
                  role="status"
                  data-testid="clinical-library-visibility-notice"
                  className="mb-2.5 rounded-md border border-amber-200 bg-amber-50/80 px-2.5 py-2 text-xs leading-snug text-amber-900"
                >
                  {bannerNotice}
                </p>
              )}
              <LibraryEntryList
                entries={visibleModeEntries}
                sections={documentSections}
                query={isIcuMode ? '' : query}
                flat={isIcuMode}
                favoriteIds={isIcuMode ? undefined : favorites.favoriteIds}
                onToggleFavorite={isIcuMode ? undefined : favorites.toggleFavorite}
                emptyMessage={
                  isIcuMode
                    ? 'No hay calculadoras o herramientas visibles.'
                    : effectiveDocumentFilter === 'favorites'
                      ? 'Marca con ★ los documentos que más usas para tenerlos a mano.'
                      : 'No hay documentos disponibles.'
                }
                onOpenTool={toolId => {
                  if (!isLibraryEntryVisible(toolId, libraryVisibility.snapshot)) return;
                  lastOpenedRowRef.current = toolId;
                  setEvictionNotice(null);
                  setActiveToolId(toolId);
                }}
                onPrintDocument={entry => {
                  if (!isLibraryEntryVisible(entry.id, visibility)) return;
                  if (entry.uploaded) void catalog.open(entry.uploaded);
                  else documentActions.print(entry);
                }}
                onFillDocument={entry => {
                  if (!isLibraryEntryVisible(entry.id, visibility)) return;
                  lastOpenedRowRef.current = entry.id;
                  setEvictionNotice(null);
                  setMedifDirty(false);
                  if (entry.editorId === 'medif') setActiveToolId('medif');
                  else if (
                    entry.editorId === 'pharmacy-return' ||
                    entry.editorId === 'pharmacy-disposal' ||
                    entry.editorId === 'registro-glicemia' ||
                    entry.editorId === 'registro-cnaf'
                  )
                    setActiveToolId(entry.editorId);
                  else if (entry.editorId) setActiveFormId(entry.editorId);
                }}
              />
            </>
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
