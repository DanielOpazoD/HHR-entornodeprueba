import { countStructuralConflicts } from '../domain/censusImportDiffFactory';
import { protectCensusDuringSync } from '@/hooks/useCensusSyncProtection';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useRef,
  type Dispatch,
  type SetStateAction,
} from 'react';
import type { RayenImportState } from '../workflow/rayenImportState';
import type { ClinicalStageResult } from '../contracts/clinicalStageResult';
import { reportRayenSyncWarning } from '../observability/rayenSyncDiagnostics';
import {
  INITIAL_RAYEN_SYNC_EXECUTION_STATE,
  isRayenSyncPreviewStage,
  isRayenSyncExecutionSettled,
  isRayenSyncStageTransitionAllowed,
  matchesRayenSyncExecution,
  type RayenSyncExecutionAction,
  type RayenSyncStage,
} from '../workflow/rayenSyncExecutionState';
import {
  createRayenSyncRunRegistry,
  stepRayenSyncExecution,
  type RayenSyncExecutionHandle,
} from '../workflow/rayenSyncRunRegistry';

interface UseRayenSyncExecutionControllerInput {
  importState: RayenImportState;
  setImportState: Dispatch<SetStateAction<RayenImportState>>;
}

/** Keeps execution identity and terminal clinical state in one correlated controller. */
export const useRayenSyncExecutionController = ({
  importState,
  setImportState,
}: UseRayenSyncExecutionControllerInput) => {
  const [execution, setExecution] = useState(INITIAL_RAYEN_SYNC_EXECUTION_STATE);
  const protecting = !isRayenSyncExecutionSettled(execution.stage);
  useLayoutEffect(() => (protecting ? protectCensusDuringSync() : undefined), [protecting]);
  const executionRef = useRef(execution);
  const [run] = useState(createRayenSyncRunRegistry);
  const importStateRef = useRef(importState);
  const clinicalRunIdRef = useRef<string | null>(null);

  /**
   * Keep the imperative identity guard current in the same tick as the reducer dispatch.
   * Async capture callbacks must not wait for React's next render before seeing cancellation,
   * supersession or a newly selected date.
   */
  const dispatchExecution = useCallback(
    (action: RayenSyncExecutionAction) => {
      const previousExecution = executionRef.current;
      const nextExecution = stepRayenSyncExecution(previousExecution, action, run);
      const actionWasAccepted = nextExecution !== previousExecution;

      if (
        action.type === 'transition' &&
        !actionWasAccepted &&
        matchesRayenSyncExecution(previousExecution, action) &&
        !isRayenSyncStageTransitionAllowed(previousExecution.stage, action.stage)
      ) {
        // The identity matched but the graph did not: a stage tried to move backwards or skip the
        // structural commit. The reducer kept the state; leave a trace so it is not silent.
        reportRayenSyncWarning('sync_stage_transition_rejected', {
          runId: action.runId,
          from: previousExecution.stage?.type ?? null,
          to: action.stage.type,
        });
      }

      if (
        action.type === 'transition' &&
        action.stage.type === 'syncing_clinical' &&
        actionWasAccepted
      ) {
        clinicalRunIdRef.current = action.runId;
      } else if (
        action.type === 'prepare' ||
        action.type === 'reset' ||
        (action.type === 'cancel' && actionWasAccepted)
      ) {
        clinicalRunIdRef.current = null;
      }

      if (actionWasAccepted) {
        executionRef.current = nextExecution;
        setExecution(nextExecution);
      }
    },
    [run]
  );
  const handle = useMemo<RayenSyncExecutionHandle>(
    () => ({ ref: executionRef, dispatch: dispatchExecution, run }),
    [dispatchExecution, run]
  );

  useEffect(() => {
    importStateRef.current = importState;
  }, [importState]);

  /** Keep reviewed payloads current for same-tick settlement and asynchronous callbacks. */
  const setImportStateCurrent = useCallback<Dispatch<SetStateAction<RayenImportState>>>(
    update => {
      const next = typeof update === 'function' ? update(importStateRef.current) : update;
      importStateRef.current = next;
      setImportState(next);
    },
    [setImportState]
  );

  const transitionExecution = useCallback(
    (stage: RayenSyncStage, runId?: string) => {
      const { context, pending } = executionRef.current;
      const effectiveRunId = runId ?? context?.runId ?? pending?.runId;
      if (!effectiveRunId) return;
      dispatchExecution({
        type: 'transition',
        runId: effectiveRunId,
        requestId: context?.requestId,
        selectedDate: context?.selectedDate ?? pending?.selectedDate,
        stage,
      });
    },
    [dispatchExecution]
  );

  const startClinicalRetry = useCallback(
    (runId: string, selectedDate: string): boolean => {
      const current = executionRef.current;
      const activeRunId = current.context?.runId ?? current.pending?.runId;
      if (activeRunId && activeRunId !== runId && !isRayenSyncExecutionSettled(current.stage)) {
        return false;
      }
      if (activeRunId !== runId || isRayenSyncExecutionSettled(current.stage)) {
        dispatchExecution({ type: 'prepare', runId, selectedDate });
      }
      dispatchExecution({
        type: 'transition',
        runId,
        selectedDate,
        stage: { type: 'syncing_clinical' },
      });
      return clinicalRunIdRef.current === runId;
    },
    [dispatchExecution]
  );

  const finishClinicalSync = useCallback(
    (result: ClinicalStageResult, runId?: string) => {
      const effectiveRunId = runId ?? clinicalRunIdRef.current;
      // A queue from an obsolete execution may drain after a newer run has started. It must not
      // clear the new run's progress or project a terminal result into its UI.
      if (!effectiveRunId || clinicalRunIdRef.current !== effectiveRunId) return;
      clinicalRunIdRef.current = null;
      const importSettlement = importStateRef.current;
      const structuralConflicts = countStructuralConflicts(importSettlement.diff);
      const skippedItems = Math.max(
        importSettlement.result?.skipped.length ?? 0,
        Number(importSettlement.hasSkippedItems)
      );
      const requiresPostCommitReview =
        structuralConflicts > 0 ||
        skippedItems > 0 ||
        executionRef.current.outcome.structuralConflicts > 0 ||
        executionRef.current.outcome.skippedItems > 0;

      // Some structural paths settle the clinical queue in the same tick as the reviewed diff.
      // Promote those facts into the canonical execution before choosing a terminal stage so a
      // partial import can never be presented as complete because React has not rendered yet.
      dispatchExecution({
        type: 'record_outcome',
        runId: effectiveRunId,
        structuralConflicts,
        skippedItems,
      });
      if (requiresPostCommitReview) {
        transitionExecution({ type: 'needs_review', scope: 'post_commit' }, effectiveRunId);
        return;
      }
      if (result.status === 'complete') {
        transitionExecution({ type: 'complete' }, effectiveRunId);
        return;
      }
      if (result.status === 'partial' || result.retry) {
        transitionExecution({ type: 'partial', retry: 'clinical_only' }, effectiveRunId);
        return;
      }
      transitionExecution({ type: 'failed' }, effectiveRunId);
    },
    [dispatchExecution, transitionExecution]
  );

  return {
    execution,
    executionRef,
    /** State, dispatch and what the run holds, as the persistence routes take them. */
    handle,
    keepsPreviewOpen: isRayenSyncPreviewStage(execution.stage),
    dispatchExecution,
    setImportStateCurrent,
    transitionExecution,
    startClinicalRetry,
    finishClinicalSync,
  };
};
