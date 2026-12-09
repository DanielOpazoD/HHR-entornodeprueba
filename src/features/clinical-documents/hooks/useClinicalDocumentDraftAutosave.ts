import { useCallback, useEffect, useRef } from 'react';
import type { Dispatch, MutableRefObject } from 'react';

import { executePersistClinicalDocumentEditorDraft } from '@/features/clinical-documents/use-cases/clinicalDocumentEditorUseCases';
import type { ClinicalDocumentRecord } from '@/domain/clinical-documents/entities';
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
}: UseClinicalDocumentDraftAutosaveParams): (() => void) => {
  const { logClinicalDocumentEdited } = useAuditContext();
  const autosaveTimerRef = useRef<number | null>(null);
  const latestAutosaveRequestIdRef = useRef(0);
  const scheduledDraftIdRef = useRef<string | null>(null);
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

      latestAutosaveRequestIdRef.current += 1;
      const requestId = latestAutosaveRequestIdRef.current;
      dispatch({ type: 'AUTOSAVE_REQUESTED' });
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

        if (requestId !== latestAutosaveRequestIdRef.current) {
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
            dispatch({ type: 'SET_IS_SAVING', value: false });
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
        if (!pendingAutosaveRef.current && draftRef.current?.id === record.id) {
          pendingAutosaveRef.current = { draft: record, requestedSnapshot };
          scheduledDraftIdRef.current = record.id;
        }
        dispatch({ type: 'AUTOSAVE_FAILED', message: failureIssue });
      } catch (error) {
        if (requestId !== latestAutosaveRequestIdRef.current) {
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
        if (!pendingAutosaveRef.current && draftRef.current?.id === record.id) {
          pendingAutosaveRef.current = { draft: record, requestedSnapshot };
          scheduledDraftIdRef.current = record.id;
        }
        dispatch({ type: 'AUTOSAVE_FAILED', message: failureMessage });
      }
    },
    [
      dispatch,
      draftRef,
      hospitalId,
      lastPersistedSnapshotRef,
      logClinicalDocumentEdited,
      persistReason,
      role,
      user,
    ]
  );
  const flushPendingAutosave = useCallback(() => {
    if (autosaveTimerRef.current) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }

    const pendingAutosave = pendingAutosaveRef.current;
    if (!pendingAutosave) {
      return;
    }

    pendingAutosaveRef.current = null;
    scheduledDraftIdRef.current = null;
    void performAutosave({
      record: pendingAutosave.draft,
      requestedSnapshot: pendingAutosave.requestedSnapshot,
    });
  }, [performAutosave]);

  const flushPendingAutosaveRef = useRef(flushPendingAutosave);

  useEffect(() => {
    flushPendingAutosaveRef.current = flushPendingAutosave;
  }, [flushPendingAutosave]);

  useEffect(() => {
    const pendingAutosave = pendingAutosaveRef.current;
    if (
      pendingAutosave &&
      scheduledDraftIdRef.current &&
      (draft?.id ?? null) !== scheduledDraftIdRef.current
    ) {
      if (autosaveTimerRef.current) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }

      pendingAutosaveRef.current = null;
      scheduledDraftIdRef.current = null;
      void performAutosave({
        record: pendingAutosave.draft,
        requestedSnapshot: pendingAutosave.requestedSnapshot,
      });
    }

    if (!draft || !canEdit || draft.isLocked || !isActive || !user || hasPendingRemoteUpdate) {
      return;
    }

    if (pendingSnapshot === null || pendingSnapshot === lastPersistedSnapshotRef.current) {
      pendingAutosaveRef.current = null;
      return;
    }

    if (autosaveTimerRef.current) {
      window.clearTimeout(autosaveTimerRef.current);
    }

    pendingAutosaveRef.current = {
      draft,
      requestedSnapshot: pendingSnapshot,
    };
    scheduledDraftIdRef.current = draft.id;

    autosaveTimerRef.current = window.setTimeout(async () => {
      autosaveTimerRef.current = null;
      pendingAutosaveRef.current = null;
      scheduledDraftIdRef.current = null;
      await performAutosave({
        record: draft,
        requestedSnapshot: pendingSnapshot,
      });
    }, AUTOSAVE_DELAY_MS);

    return () => {
      if (autosaveTimerRef.current) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
    };
  }, [
    canEdit,
    draft,
    hasPendingRemoteUpdate,
    pendingSnapshot,
    isActive,
    lastPersistedSnapshotRef,
    performAutosave,
    user,
  ]);

  useEffect(() => {
    if (!isActive || !canEdit || hasPendingRemoteUpdate || typeof window === 'undefined') {
      return;
    }
    const handleOnline = () => {
      if (pendingAutosaveRef.current) {
        flushPendingAutosave();
      }
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [canEdit, flushPendingAutosave, hasPendingRemoteUpdate, isActive]);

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
    []
  );

  return flushPendingAutosave;
};
