import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';

import type {
  ClinicalDocumentRecord,
  ClinicalDocumentValidationIssue,
} from '@/domain/clinical-documents/entities';
import { hydrateClinicalDocumentRecord } from '@/domain/clinical-documents/compatibility';
import type { ClinicalDocumentSheetDocumentActions } from '@/features/clinical-documents/components/clinicalDocumentSheetShared';
import { serializeClinicalDocument } from '@/features/clinical-documents/controllers/clinicalDocumentWorkspaceController';
import {
  clinicalDocumentDraftReducer,
  createClinicalDocumentDraftReducerInitialState,
  type ClinicalDocumentDraftBaseState,
} from '@/features/clinical-documents/hooks/clinicalDocumentDraftReducer';
import { useClinicalDocumentDraftAutosave } from '@/features/clinical-documents/hooks/useClinicalDocumentDraftAutosave';
import { useClinicalDocumentDraftRemoteSync } from '@/features/clinical-documents/hooks/useClinicalDocumentDraftRemoteSync';

/** Validates a clinical document for required patient fields, sections, physician, and specialty. */
export const validateClinicalDocument = (
  record: ClinicalDocumentRecord
): ClinicalDocumentValidationIssue[] => {
  const issues: ClinicalDocumentValidationIssue[] = [];

  const requiredPatientFields = record.patientFields.filter(
    field => field.visible !== false && ['nombre', 'rut', 'fing', 'finf', 'hinf'].includes(field.id)
  );

  requiredPatientFields.forEach(field => {
    if (!field.value.trim()) {
      issues.push({
        path: `patientFields.${field.id}`,
        message: `${field.label} es obligatorio.`,
      });
    }
  });

  record.sections.forEach(section => {
    if (section.visible === false || !section.required) {
      return;
    }
    if (!section.content.trim()) {
      issues.push({
        path: `sections.${section.id}`,
        message: `${section.title} es obligatorio.`,
      });
    }
  });

  if (!record.medico.trim()) {
    issues.push({
      path: 'medico',
      message: 'Médico es obligatorio.',
    });
  }

  if (!record.especialidad.trim()) {
    issues.push({
      path: 'especialidad',
      message: 'Especialidad es obligatoria.',
    });
  }

  return issues;
};

interface UseClinicalDocumentWorkspaceDraftParams {
  documents: ClinicalDocumentRecord[];
  selectedDocumentId: string | null;
  canEdit: boolean;
  isActive: boolean;
  hospitalId: string;
  role: string;
  persistReason: 'autosave' | 'admin_fix';
  user: {
    uid?: string;
    email?: string | null;
    displayName?: string | null;
  } | null;
}

export interface ClinicalDocumentWorkspaceDraftState extends ClinicalDocumentSheetDocumentActions {
  draft: ClinicalDocumentRecord | null;
  hasLocalDraftChanges: boolean;
  setDraft: Dispatch<SetStateAction<ClinicalDocumentRecord | null>>;
  isSaving: boolean;
  autosaveError: string | null;
  hasPendingRemoteUpdate: boolean;
  lastSavedAt: string | undefined;
  lastPersistedSnapshotRef: MutableRefObject<string>;
  flushPendingAutosave: () => void;
  documentActions: ClinicalDocumentSheetDocumentActions;
  annexActions: {
    onPatchContent: (content: string) => void;
    onSetIncludedInPrint: (included: boolean) => void;
    onClear: () => void;
  };
  ieehActions: {
    onPatchDraft: (
      draft: import('@/features/clinical-documents/contracts/ieehContracts').ClinicalDocumentIeehDraft
    ) => void;
    onClearDraft: () => void;
  };
  restoreTemplateContent: () => void;
  addClinicalUpdate: () => void;
  applyRemoteUpdate: () => void;
  dismissRemoteUpdate: () => void;
}

const hydrateIncomingDocument = (
  document: ClinicalDocumentRecord | null
): ClinicalDocumentRecord | null =>
  document ? hydrateClinicalDocumentRecord(structuredClone(document)) : null;

export const useClinicalDocumentWorkspaceDraft = ({
  documents,
  selectedDocumentId,
  canEdit,
  isActive,
  hospitalId,
  role,
  persistReason,
  user,
}: UseClinicalDocumentWorkspaceDraftParams): ClinicalDocumentWorkspaceDraftState => {
  const [state, dispatch] = useReducer(
    clinicalDocumentDraftReducer,
    undefined,
    createClinicalDocumentDraftReducerInitialState
  );
  const lastPersistedSnapshotRef = useRef<string>('');
  const draftRef = useRef<ClinicalDocumentRecord | null>(null);
  const draftDirtyRef = useRef(false);
  const baseStateRef = useRef<ClinicalDocumentDraftBaseState>(state.baseState);

  const draftSnapshot = useMemo(() => serializeClinicalDocument(state.draft), [state.draft]);
  const hasLocalDraftChanges = draftSnapshot !== state.baseState.snapshot;

  useEffect(() => {
    draftRef.current = state.draft;
    draftDirtyRef.current = hasLocalDraftChanges;
    baseStateRef.current = state.baseState;
    lastPersistedSnapshotRef.current = state.baseState.snapshot;
  }, [hasLocalDraftChanges, state.baseState, state.draft]);

  useClinicalDocumentDraftRemoteSync({
    documents,
    selectedDocumentId,
    hasPendingRemoteUpdate: state.hasPendingRemoteUpdate,
    pendingRemoteState: state.pendingRemoteState,
    dispatch,
    draftRef,
    draftDirtyRef,
    baseStateRef,
  });

  const flushPendingAutosave = useClinicalDocumentDraftAutosave({
    draft: state.draft,
    pendingSnapshot: hasLocalDraftChanges ? draftSnapshot : null,
    hasPendingRemoteUpdate: state.hasPendingRemoteUpdate,
    canEdit,
    isActive,
    hospitalId,
    role,
    persistReason,
    user,
    dispatch,
    draftRef,
    lastPersistedSnapshotRef,
  });

  const setDraft = useCallback<Dispatch<SetStateAction<ClinicalDocumentRecord | null>>>(
    nextDraftOrUpdater => {
      const nextDraft =
        typeof nextDraftOrUpdater === 'function'
          ? nextDraftOrUpdater(draftRef.current)
          : nextDraftOrUpdater;
      const hydratedDraft = hydrateIncomingDocument(nextDraft);
      const nextSnapshot = serializeClinicalDocument(hydratedDraft);
      const currentDraft = draftRef.current;
      const currentSnapshot = serializeClinicalDocument(currentDraft);

      if (
        (hydratedDraft?.id ?? null) === (currentDraft?.id ?? null) &&
        nextSnapshot === currentSnapshot
      ) {
        return;
      }

      dispatch({
        type: 'LOAD_DOCUMENT',
        document: hydratedDraft,
        snapshot: nextSnapshot,
      });
    },
    []
  );

  // React guarantees `dispatch` is referentially stable, so wrapping all pure dispatchers once
  // prevents invalidating downstream `useMemo`/`useCallback` chains on every keystroke.
  const stableActions = useMemo(() => {
    const documentActions: ClinicalDocumentSheetDocumentActions = {
      patchDocumentTitle: title => dispatch({ type: 'PATCH_DOCUMENT_TITLE', title }),
      patchPatientInfoTitle: title => dispatch({ type: 'PATCH_PATIENT_INFO_TITLE', title }),
      patchPatientField: (fieldId, value) => dispatch({ type: 'PATCH_FIELD', fieldId, value }),
      patchPatientFieldLabel: (fieldId, label) =>
        dispatch({ type: 'PATCH_FIELD_LABEL', fieldId, label }),
      setPatientFieldVisibility: (fieldId, visible) =>
        dispatch({ type: 'SET_FIELD_VISIBILITY', fieldId, visible }),
      patchSectionTitle: (sectionId, title) =>
        dispatch({ type: 'PATCH_SECTION_TITLE', sectionId, title }),
      patchSection: (sectionId, content) => dispatch({ type: 'PATCH_SECTION', sectionId, content }),
      setSectionLayout: (sectionId, layout) =>
        dispatch({ type: 'PATCH_SECTION_LAYOUT', sectionId, layout }),
      setSectionVisibility: (sectionId, visible) =>
        dispatch({ type: 'SET_SECTION_VISIBILITY', sectionId, visible }),
      moveSection: (sectionId, direction) =>
        dispatch({ type: 'MOVE_SECTION', sectionId, direction }),
      reorderSection: (sourceSectionId, targetSectionId) =>
        dispatch({ type: 'REORDER_SECTION', sourceSectionId, targetSectionId }),
      addSection: (referenceSectionId, position) =>
        dispatch({ type: 'INSERT_SECTION', referenceSectionId, position }),
      patchFooterLabel: (kind, title) => dispatch({ type: 'PATCH_FOOTER_LABEL', kind, title }),
      patchDocumentMeta: patch => dispatch({ type: 'PATCH_DOCUMENT_META', patch }),
      patchUpdateDate: (sectionId, date) =>
        dispatch({ type: 'PATCH_UPDATE_DATE', sectionId, date }),
      patchUpdateTime: (sectionId, time) =>
        dispatch({ type: 'PATCH_UPDATE_TIME', sectionId, time }),
    };

    const annexActions = {
      onPatchContent: (content: string) => dispatch({ type: 'PATCH_ANNEX_CONTENT', content }),
      onSetIncludedInPrint: (included: boolean) =>
        dispatch({ type: 'PATCH_ANNEX_INCLUDED_IN_PRINT', included }),
      onClear: () => dispatch({ type: 'CLEAR_ANNEX_CONTENT' }),
    };

    const ieehActions = {
      onPatchDraft: (
        draft: import('@/features/clinical-documents/contracts/ieehContracts').ClinicalDocumentIeehDraft
      ) => dispatch({ type: 'PATCH_IEEH_DRAFT', draft }),
      onClearDraft: () => dispatch({ type: 'CLEAR_IEEH_DRAFT' }),
    };

    return {
      documentActions,
      annexActions,
      ieehActions,
      restoreTemplateContent: () => dispatch({ type: 'RESTORE_TEMPLATE_CONTENT' }),
      addClinicalUpdate: () => dispatch({ type: 'ADD_CLINICAL_UPDATE' }),
      applyRemoteUpdate: () => dispatch({ type: 'APPLY_REMOTE_UPDATE' }),
      dismissRemoteUpdate: () => dispatch({ type: 'DISMISS_REMOTE_UPDATE' }),
    };
  }, []);

  return {
    draft: state.draft,
    hasLocalDraftChanges,
    lastSavedAt: state.baseState.updatedAt || undefined,
    setDraft,
    isSaving: state.isSaving,
    autosaveError: state.autosaveError,
    hasPendingRemoteUpdate: state.hasPendingRemoteUpdate,
    lastPersistedSnapshotRef,
    flushPendingAutosave,
    ...stableActions,
    ...stableActions.documentActions,
  };
};
