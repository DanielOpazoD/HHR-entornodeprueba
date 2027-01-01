import type { ClinicalDocumentsWorkspacePatientContract } from '@/features/clinical-documents/contracts/clinicalDocumentsPatientContract';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { createPortal } from 'react-dom';
import { CirclePause, PanelLeftClose, PanelLeftOpen } from 'lucide-react';

import '@/features/clinical-documents/styles/clinicalDocumentSheet.css';

import { ClinicalDocumentFormattingToolbar } from '@/features/clinical-documents/components/ClinicalDocumentFormattingToolbar';
import { ClinicalDocumentStatusBar } from '@/features/clinical-documents/components/ClinicalDocumentStatusBar';
import { ClinicalDocumentsSidebar } from '@/features/clinical-documents/components/ClinicalDocumentsSidebar';
import { ClinicalDocumentSheet } from '@/features/clinical-documents/components/ClinicalDocumentSheet';
import { ClinicalDocumentLabInsertDialog } from '@/features/clinical-documents/components/ClinicalDocumentLabInsertDialog';
import type { ClinicalDocumentRecord } from '@/domain/clinical-documents/entities';
import { ClinicalDocumentMMRADCopyDialog } from '@/features/clinical-documents/components/ClinicalDocumentMMRADCopyDialog';
import { ClinicalDocumentsMinimizedContext } from '@/features/clinical-documents/components/ClinicalDocumentsMinimizedContext';
import { useClinicalDocumentsWorkspaceModel } from '@/features/clinical-documents/hooks/useClinicalDocumentsWorkspaceModel';
import { useClinicalDocumentSheetState } from '@/features/clinical-documents/hooks/useClinicalDocumentSheetState';
import { escapeHtml } from '@/utils/htmlEscape';
import { isValidRut } from '@/utils/rutUtils';

const PatientCnafDialog = lazyWithRetry(() =>
  import('@/features/clinical-library/quick-action')
    .then(module => module.loadPatientCnafDialog())
    .then(module => ({ default: module.PatientCnafDialog }))
);

const ZOOM_STEP = 10;
const ZOOM_MIN = 60;
const ZOOM_MAX = 150;
const ZOOM_DEFAULT = 110;
const ZOOM_WITH_SIDEBAR_COLLAPSED = 130;

interface ExternalDialogSelection {
  contextKey: string;
  kind: 'lab' | 'mmrad';
}

interface ResolveClinicalDocumentInsertTargetParams {
  document: ClinicalDocumentRecord | null;
  activeEditorSectionId: string | null;
  text: string;
}

interface ClinicalDocumentInsertTarget {
  sectionId: string;
  content: string;
}

export const resolveClinicalDocumentInsertTarget = ({
  document,
  activeEditorSectionId,
  text,
}: ResolveClinicalDocumentInsertTargetParams): ClinicalDocumentInsertTarget | null => {
  if (!document) {
    return null;
  }

  const visibleSections = document.sections.filter(section => section.visible !== false);
  const targetSection =
    visibleSections.find(section => section.id === activeEditorSectionId) ?? visibleSections[0];

  if (!targetSection) {
    return null;
  }

  const existing = targetSection.content || '';
  const separator = existing.trim() ? '<br>' : '';

  return {
    sectionId: targetSection.id,
    content: `${existing}${separator}${text}`,
  };
};

interface ClinicalDocumentsWorkspaceProps {
  patient: ClinicalDocumentsWorkspacePatientContract;
  currentDateString: string;
  bedId: string;
  isActive?: boolean;
  isMinimized?: boolean;
  initialDocumentId?: string | null;
  headerActionsContainerId?: string;
  onUnsavedStateChange?: (hasUnsavedOrError: boolean) => void;
}

export const ClinicalDocumentsWorkspace: React.FC<ClinicalDocumentsWorkspaceProps> = ({
  patient,
  currentDateString,
  bedId,
  isActive = true,
  isMinimized = false,
  initialDocumentId,
  headerActionsContainerId,
  onUnsavedStateChange,
}) => {
  const { canRead, episodeKey, sidebarProps, sheetModel } = useClinicalDocumentsWorkspaceModel({
    patient,
    currentDateString,
    bedId,
    isActive,
    initialDocumentId,
  });
  const sheetState = useClinicalDocumentSheetState(sheetModel.selectedDocument);
  const { flushPendingAutosave } = sheetModel.chrome;
  const hasUnsavedOrError =
    sheetModel.chrome.hasLocalDraftChanges || Boolean(sheetModel.chrome.autosaveError);

  useEffect(() => {
    onUnsavedStateChange?.(hasUnsavedOrError);
    return () => onUnsavedStateChange?.(false);
  }, [hasUnsavedOrError, onUnsavedStateChange]);
  const { handleEditorDeactivate: deactivateEditor } = sheetState;
  const [cnafOpen, setCnafOpen] = useState(false);
  if (
    useChangedOnRender(
      [
        isActive,
        isMinimized,
        canRead,
        currentDateString,
        bedId,
        episodeKey,
        patient.rut,
        patient.patientName,
      ],
      'updatesOnly'
    )
  ) {
    setCnafOpen(false);
  }
  const [zoom, setZoom] = useState(ZOOM_DEFAULT);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [isCompactViewport, setIsCompactViewport] = useState(false);
  const zoomBeforeSidebarCollapseRef = useRef(ZOOM_DEFAULT);
  const [externalDialog, setExternalDialog] = useState<ExternalDialogSelection | null>(null);
  const canQueryChileanExternalSystems =
    Boolean(patient.rut?.trim()) &&
    patient.documentType !== 'Pasaporte' &&
    isValidRut(patient.rut!.trim());
  const externalDialogContextKey =
    isActive &&
    canRead &&
    sheetModel.canEdit &&
    canQueryChileanExternalSystems &&
    sheetModel.selectedDocument
      ? JSON.stringify([patient.rut, episodeKey, sheetModel.selectedDocument.id])
      : null;
  const visibleExternalDialog =
    externalDialog?.contextKey === externalDialogContextKey ? externalDialog : null;
  if (externalDialog && !visibleExternalDialog) {
    setExternalDialog(null);
  }

  const handleInsertLabText = useCallback(
    (text: string) => {
      const insertedAtCursor = sheetState.insertHtml(
        `${escapeHtml(text).replace(/\n/g, '<br>')}<br>`
      );
      if (insertedAtCursor) return;

      const insertTarget = resolveClinicalDocumentInsertTarget({
        document: sheetModel.selectedDocument,
        activeEditorSectionId: sheetState.activeEditorSectionId,
        text,
      });
      if (!insertTarget) return;
      sheetModel.documentActions.patchSection(insertTarget.sectionId, insertTarget.content);
    },
    [sheetModel, sheetState]
  );

  const handleToggleSidebar = useCallback(() => {
    setIsSidebarCollapsed(collapsed => {
      if (collapsed) {
        setZoom(zoomBeforeSidebarCollapseRef.current);
        return false;
      }

      zoomBeforeSidebarCollapseRef.current = zoom;
      setZoom(currentZoom =>
        Math.min(ZOOM_MAX, Math.max(currentZoom, ZOOM_WITH_SIDEBAR_COLLAPSED))
      );
      return true;
    });
  }, [zoom]);

  const handleEditorDeactivate = useCallback(
    (sectionId: string) => {
      deactivateEditor(sectionId);
      flushPendingAutosave();
    },
    [deactivateEditor, flushPendingAutosave]
  );

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') {
      return undefined;
    }

    const mediaQuery = window.matchMedia('(max-width: 767px)');
    const syncCompactViewport = () => setIsCompactViewport(mediaQuery.matches);

    syncCompactViewport();
    mediaQuery.addEventListener('change', syncCompactViewport);
    return () => mediaQuery.removeEventListener('change', syncCompactViewport);
  }, []);

  if (!canRead) {
    return (
      <p className="p-4 text-sm text-slate-600">No tienes permisos para acceder a este módulo.</p>
    );
  }

  const toolbarNode = sheetModel.selectedDocument ? (
    <ClinicalDocumentFormattingToolbar
      selectedDocument={sheetModel.selectedDocument}
      canEdit={sheetModel.canEdit}
      formattingDisabled={sheetState.formattingDisabled || !sheetModel.canEdit}
      isFormattingOpen={sheetState.isFormattingOpen && !isMinimized}
      canUndo={sheetState.activeEditorHistoryState.canUndo}
      canRedo={sheetState.activeEditorHistoryState.canRedo}
      onPrint={sheetModel.chrome.onPrint}
      onRestoreTemplate={sheetModel.chrome.onRestoreTemplate}
      onToggleFormatting={() => sheetState.setIsFormattingOpen(prev => !prev)}
      onApplyFormatting={sheetState.applyFormatting}
      onInsertHtml={sheetState.insertHtml}
      zoom={isCompactViewport ? undefined : zoom}
      onZoomIn={() => setZoom(z => Math.min(ZOOM_MAX, z + ZOOM_STEP))}
      onZoomOut={() => setZoom(z => Math.max(ZOOM_MIN, z - ZOOM_STEP))}
    />
  ) : null;

  const statusNode = sheetModel.selectedDocument ? (
    <ClinicalDocumentStatusBar
      isSaving={sheetModel.chrome.isSaving}
      lastSavedAt={sheetModel.chrome.lastSavedAt}
      hasLocalDraftChanges={sheetModel.chrome.hasLocalDraftChanges}
      autosaveError={sheetModel.chrome.autosaveError}
      onRetryAutosave={
        sheetModel.canEdit &&
        !sheetModel.selectedDocument.isLocked &&
        !sheetModel.chrome.hasPendingRemoteUpdate
          ? flushPendingAutosave
          : undefined
      }
    />
  ) : null;

  const headerActionsContainer = headerActionsContainerId
    ? document.getElementById(headerActionsContainerId)
    : null;

  const sidebarToggle = (
    <button
      type="button"
      onClick={handleToggleSidebar}
      aria-label={isSidebarCollapsed ? 'Mostrar panel lateral' : 'Ocultar panel lateral'}
      title={isSidebarCollapsed ? 'Mostrar panel lateral' : 'Ocultar panel lateral'}
      className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-teal-800"
    >
      {isSidebarCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
    </button>
  );
  const editorTools = (
    <>
      {toolbarNode}
      {statusNode}
    </>
  );
  const workspaceGridClass = isSidebarCollapsed
    ? 'grid h-[86dvh] max-h-full grid-cols-[minmax(0,1fr)] overflow-hidden'
    : 'grid h-[86dvh] max-h-full grid-cols-[256px_minmax(0,1fr)] overflow-hidden max-md:grid-cols-[minmax(0,1fr)] max-md:grid-rows-[auto_minmax(0,1fr)]';
  const effectiveZoom = isCompactViewport ? 100 : zoom;
  const inlineTools = !headerActionsContainer || isCompactViewport;

  return (
    <ClinicalDocumentsMinimizedContext.Provider value={isMinimized}>
      <div
        className={workspaceGridClass}
        data-testid="clinical-documents-workspace"
        data-module="clinical-documents"
        data-unsaved-changes={hasUnsavedOrError || sheetModel.chrome.isSaving || undefined}
      >
        {isActive && !isMinimized && cnafOpen && (
          <React.Suspense fallback={null}>
            <PatientCnafDialog
              patient={patient}
              date={currentDateString}
              onClose={() => setCnafOpen(false)}
            />
          </React.Suspense>
        )}
        {headerActionsContainer &&
          createPortal(
            <>
              {sidebarToggle}
              {!inlineTools && editorTools}
            </>,
            headerActionsContainer
          )}
        {!isSidebarCollapsed && (
          <div className="min-h-0 min-w-0 overflow-y-auto overflow-x-hidden border-r border-slate-200 max-md:max-h-[35dvh] max-md:border-b max-md:border-r-0">
            <ClinicalDocumentsSidebar
              {...sidebarProps}
              onOpenCnaf={patient.patientName ? () => setCnafOpen(true) : undefined}
              onOpenLabDialog={
                externalDialogContextKey
                  ? () => setExternalDialog({ contextKey: externalDialogContextKey, kind: 'lab' })
                  : undefined
              }
              onOpenMMRADDialog={
                externalDialogContextKey
                  ? () => setExternalDialog({ contextKey: externalDialogContextKey, kind: 'mmrad' })
                  : undefined
              }
            />
          </div>
        )}

        <section className="relative flex min-h-0 min-w-0 flex-col bg-slate-100">
          {inlineTools && (!headerActionsContainer || toolbarNode) && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 border-b border-slate-200 bg-white px-2 py-1">
              {!headerActionsContainer && sidebarToggle}
              {editorTools}
            </div>
          )}
          {sheetModel.chrome.hasPendingRemoteUpdate && (
            <div
              role="alert"
              className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950"
            >
              <div className="flex min-w-0 flex-1 basis-72 items-start gap-2">
                <CirclePause
                  size={16}
                  aria-hidden="true"
                  className="mt-0.5 shrink-0 text-amber-700"
                />
                <div>
                  <strong className="font-semibold">Autoguardado en pausa</strong>
                  <p>
                    Otro profesional editó este documento. Cargar su versión reemplaza tu borrador.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={sheetModel.chrome.onApplyRemoteUpdate}
                  className="h-8 rounded-md border border-slate-300 bg-white px-2.5 font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cargar versión remota
                </button>
                <button
                  type="button"
                  onClick={sheetModel.chrome.onDismissRemoteUpdate}
                  className="h-8 rounded-md border border-teal-700 bg-white px-2.5 font-semibold text-teal-800 hover:bg-teal-50"
                >
                  Mantener mis cambios
                </button>
              </div>
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-auto p-3 max-md:p-2">
            <div
              data-testid="clinical-document-sheet-zoom-layer"
              style={{ zoom: effectiveZoom / 100 }}
            >
              <ClinicalDocumentSheet
                key={sheetModel.selectedDocument?.id ?? 'no-document'}
                selectedDocument={sheetModel.selectedDocument}
                canEdit={sheetModel.canEdit}
                documentActions={sheetModel.documentActions}
                editorState={{
                  activeTitleTarget: sheetState.activeTitleTarget,
                  activeEditorSectionId: sheetState.activeEditorSectionId,
                  onSetActiveTitleTarget: sheetState.setActiveTitleTarget,
                  draggedSectionId: sheetState.draggedSectionId,
                  dragOverSectionId: sheetState.dragOverSectionId,
                  dragHandlers: sheetState.sectionDragHandlers,
                  activePlanSubsectionId: sheetState.activePlanSubsectionId,
                  onSetActivePlanSubsectionId: sheetState.setActivePlanSubsectionId,
                  onEditorActivate: sheetState.handleEditorActivate,
                  onEditorDeactivate: handleEditorDeactivate,
                  onUploadPastedImage: sheetModel.onUploadPastedImage,
                  onImagePasteRejected: sheetModel.onImagePasteRejected,
                }}
                indications={{
                  ...sheetModel.indicationsCatalog,
                  isPanelOpen: sheetState.isIndicationsPanelOpen && !isMinimized,
                  onTogglePanel: () => sheetState.setIsIndicationsPanelOpen(prev => !prev),
                }}
                attachments={sheetModel.attachments}
                annex={sheetModel.annex}
                signature={sheetModel.signature}
              />
            </div>
          </div>
        </section>

        {!isMinimized && visibleExternalDialog?.kind === 'lab' && patient.rut && (
          <ClinicalDocumentLabInsertDialog
            key={visibleExternalDialog.contextKey}
            patientRut={patient.rut}
            onInsert={handleInsertLabText}
            onClose={() => setExternalDialog(null)}
          />
        )}
        {!isMinimized && visibleExternalDialog?.kind === 'mmrad' && patient.rut && (
          <ClinicalDocumentMMRADCopyDialog
            key={visibleExternalDialog.contextKey}
            patientRut={patient.rut}
            onClose={() => setExternalDialog(null)}
          />
        )}
      </div>
    </ClinicalDocumentsMinimizedContext.Provider>
  );
};
