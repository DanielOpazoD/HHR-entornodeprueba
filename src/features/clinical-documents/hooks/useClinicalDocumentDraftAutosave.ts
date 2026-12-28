import { guardUnsavedChanges } from '@/shared/runtime/guardUnsavedChanges';
import { useCallback, useEffect, useRef } from 'react';
import type { Dispatch, MutableRefObject } from 'react';

import { executePersistClinicalDocumentEditorDraft } from '@/features/clinical-documents/use-cases/clinicalDocumentEditorUseCases';
import type { ClinicalDocumentRecord } from '@/domain/clinical-documents/entities';
import { useLatestRef } from '@/hooks/useLatestRef';
import { useAuditContext } from '@/context/AuditContext';
import { recordOperationalOutcome } from '@/services/observability/operationalTelemetryOutcomeRecorder';
import { recordOperationalTelemetry } from '@/services/observability/operationalTelemetryRecorder';
import { recordCriticalClinicalAction } from '@/services/observability/criticalClinicalActionRecorder';
import { serializeClinicalDocument } from '@/features/clinical-documents/controllers/clinicalDocumentWorkspaceController';
import type { ClinicalDocumentDraftAction } from '@/features/clinical-documents/hooks/clinicalDocumentDraftReducer';

interface UseClinicalDocumentDraftAutosaveParams {
  draft: ClinicalDocumentRecord | null;
  pendingSnapshot: string | null;
  hasPendingRemoteUpdate?: boolean;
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
  dispatch: Dispatch<ClinicalDocumentDraftAction>;
  draftRef: MutableRefObject<ClinicalDocumentRecord | null>;
  lastPersistedSnapshotRef: MutableRefObject<string>;
  onBackgroundAutosaveError?: (title: string, message?: string) => void;
}

const AUTOSAVE_DELAY_MS = 900;

export const useClinicalDocumentDraftAutosave = ({
  draft,
  pendingSnapshot,
  hasPendingRemoteUpdate = false,
  canEdit,
  isActive,
  hospitalId,
  role,
  persistReason,
  user,
  dispatch,
  draftRef,
  lastPersistedSnapshotRef,
  onBackgroundAutosaveError,
}: UseClinicalDocumentDraftAutosaveParams): (() => void) => {
  const { logClinicalDocumentEdited } = useAuditContext();
  const autosaveTimerRef = useRef<number | null>(null);
  const latestRequestIdByDocRef = useRef(new Map<string, number>());
  const canSave = canEdit && !!user && !draft?.isLocked && !hasPendingRemoteUpdate;
  const unsaved = Boolean(isActive && canEdit && user && draft && pendingSnapshot !== null);
  useEffect(() => (unsaved ? guardUnsavedChanges() : undefined), [unsaved]);
  const retrySnapshotRef = useLatestRef(canSave ? pendingSnapshot : null);
  const pendingAutosaveRef = useRef<{
    draft: ClinicalDocumentRecord;
    requestedSnapshot: string;
  } | null>(null);

  const performAutosave = useCallback(
    async ({
      record,
      requestedSnapshot,
    }: {
      record: ClinicalDocumentRecord;
      requestedSnapshot: string;
    }) => {
      if (!user) {
        return;
      }

      const requestId = (latestRequestIdByDocRef.current.get(record.id) ?? 0) + 1;
      latestRequestIdByDocRef.current.set(record.id, requestId);
      const isActiveDraft = () => (draftRef.current?.id ?? null) === record.id;
      const isLatestForDocument = () =>
        latestRequestIdByDocRef.current.get(record.id) === requestId;
      if (isActiveDraft()) dispatch({ type: 'AUTOSAVE_REQUESTED' });
      // A late failure must not requeue a resolved edit or a conflicted draft.
      const retainForRetry = () => {
        if (
          !pendingAutosaveRef.current &&
          draftRef.current?.id === record.id &&
          retrySnapshotRef.current === requestedSnapshot
        ) {
          pendingAutosaveRef.current = { draft: record, requestedSnapshot };
        }
      };
      const recordCriticalSave = (
        recordToTrack: ClinicalDocumentRecord,
        outcome: 'success' | 'failed',
        issues?: string[]
      ) => {
        recordCriticalClinicalAction({
          category: 'clinical_document',
          action: 'clinical_document_saved',
          outcome,
          clinicalDate: recordToTrack.sourceDailyRecordDate,
          bedId: recordToTrack.sourceBedId,
          patientRut: recordToTrack.patientRut,
          documentId: recordToTrack.id,
          documentType: recordToTrack.templateId,
          userId: user.uid,
          userRole: role,
          issues,
        });
      };

      try {
        const result = await executePersistClinicalDocumentEditorDraft({
          record,
          hospitalId,
          role,
          user,
          reason: persistReason,
        });

        recordOperationalOutcome('clinical_document', 'autosave_clinical_document', result, {
          date: record.sourceDailyRecordDate,
          context: { documentId: record.id },
        });

        if (!isLatestForDocument()) {
          return;
        }

        if (result.status === 'success' && result.data) {
          recordCriticalSave(result.data, 'success');
          if (persistReason !== 'admin_fix') {
            void logClinicalDocumentEdited(
              result.data.id,
              result.data.templateId,
              result.data.title,
              result.data.patientRut,
              result.data.sourceDailyRecordDate
            );
          }
          const currentDraft = draftRef.current;
          if ((currentDraft?.id ?? null) !== result.data.id) {
            return;
          }
          lastPersistedSnapshotRef.current = requestedSnapshot;
          dispatch({
            type: 'AUTOSAVE_COMMIT_BASE',
            document: result.data,
            requestedSnapshot,
            savedSnapshot:
              result.data === record ? requestedSnapshot : serializeClinicalDocument(result.data),
          });
          return;
        }

        const failureIssue = result.issues[0]?.message || 'No se pudieron guardar los cambios.';
        recordOperationalTelemetry({
          category: 'clinical_document',
          status: 'failed',
          operation: 'autosave_clinical_document_rejected',
          date: record.sourceDailyRecordDate,
          issues: [failureIssue],
          context: { documentId: record.id },
        });
        recordCriticalSave(record, 'failed', [failureIssue]);
        if (isActiveDraft()) {
          retainForRetry();
          dispatch({ type: 'AUTOSAVE_FAILED', message: failureIssue });
        } else {
          onBackgroundAutosaveError?.(
            `No se guardó «${record.title || 'Documento clínico'}»`,
            failureIssue
          );
        }
      } catch (error) {
        if (!isLatestForDocument()) {
          return;
        }

        const failureMessage =
          error instanceof Error ? error.message : 'No se pudieron guardar los cambios.';
        recordOperationalTelemetry({
          category: 'clinical_document',
          status: 'failed',
          operation: 'autosave_clinical_document',
          date: record.sourceDailyRecordDate,
          issues: [failureMessage],
          context: { documentId: record.id },
        });
        recordCriticalSave(record, 'failed', [failureMessage]);
        if (isActiveDraft()) {
          retainForRetry();
          dispatch({ type: 'AUTOSAVE_FAILED', message: failureMessage });
        } else {
          onBackgroundAutosaveError?.(
            `No se guardó «${record.title || 'Documento clínico'}»`,
            failureMessage
          );
        }
      }
    },
    [
      dispatch,
      draftRef,
      retrySnapshotRef,
      hospitalId,
      lastPersistedSnapshotRef,
      logClinicalDocumentEdited,
      onBackgroundAutosaveError,
      persistReason,
      role,
      user,
    ]
  );
  const flushPendingAutosave = useCallback(() => {
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }

    const pendingAutosave = pendingAutosaveRef.current;
    if (!pendingAutosave) {
      return;
    }

    pendingAutosaveRef.current = null;
    void performAutosave({
      record: pendingAutosave.draft,
      requestedSnapshot: pendingAutosave.requestedSnapshot,
    });
  }, [performAutosave]);

  const flushPendingAutosaveRef = useLatestRef(flushPendingAutosave);

  useEffect(() => {
    const pending = pendingAutosaveRef.current;
    if (!user || !canEdit) {
      pendingAutosaveRef.current = null;
      return;
    }
    if (pending && pending.draft.id !== draft?.id) flushPendingAutosave();
    if (!draft || !canSave) {
      pendingAutosaveRef.current = null;
      return;
    }
    if (!isActive) return;

    if (pendingSnapshot === null || pendingSnapshot === lastPersistedSnapshotRef.current) {
      pendingAutosaveRef.current = null;
      return;
    }

    pendingAutosaveRef.current = { draft, requestedSnapshot: pendingSnapshot };
    autosaveTimerRef.current = window.setTimeout(flushPendingAutosave, AUTOSAVE_DELAY_MS);

    return () => {
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
    };
  }, [
    canEdit,
    draft,
    canSave,
    pendingSnapshot,
    isActive,
    lastPersistedSnapshotRef,
    flushPendingAutosave,
    user,
  ]);

  useEffect(() => {
    if (!isActive || !canSave || typeof window === 'undefined') {
      return;
    }
    // Flush a scheduled edit once. Failed writes remain queued for online or explicit retry.
    const flushScheduled = () => {
      if (autosaveTimerRef.current !== null) flushPendingAutosave();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushScheduled();
    };
    window.addEventListener('online', flushPendingAutosave);
    window.addEventListener('pagehide', flushScheduled);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('online', flushPendingAutosave);
      window.removeEventListener('pagehide', flushScheduled);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [canSave, flushPendingAutosave, isActive]);

  useEffect(() => {
    if (isActive) {
      return;
    }

    flushPendingAutosave();
  }, [flushPendingAutosave, isActive]);

  useEffect(
    () => () => {
      flushPendingAutosaveRef.current();
    },
    [flushPendingAutosaveRef]
  );

  return flushPendingAutosave;
};
