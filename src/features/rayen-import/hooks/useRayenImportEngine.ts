import { captureAuthoringSession } from '@/services/session/authoringSession';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useDailyRecordData } from '@/context/DailyRecordContext';
import { useAuth } from '@/context/AuthContext';
import * as dailyRecordQuery from '@/hooks/useDailyRecordQuery';
import { useRepositories } from '@/context/RepositoryContext';
import { isAdminAppRole } from '@/shared/access/operationalAccessPolicy';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { RayenImportPolicy } from '../settings/rayenImportSettings';
import { resolveRayenPolicyBlockMessage, type RayenImportPolicyStatus } from './useRayenImportMode';
import {
  INITIAL_RAYEN_IMPORT_STATE,
  visibleErrorTechnicalDetail,
  type RayenImportState,
} from './rayenImportState';
import { useRayenSyncAudit } from './useRayenSyncAudit';
import { useRayenClinicalFill } from './useRayenClinicalFill';
import { useHistoricalCudyrPersistence } from './useHistoricalCudyrPersistence';
import { useRayenSnapshotPreview } from './useRayenSnapshotPreview';
import { useNursesQuery, useTensQuery } from '@/hooks/useStaffQuery';
import { savedStaffRows } from '@/services/staff/eloisaStaffIdentity';
import { invalidateRayenFillAttempt, reportRayenStaffingOutcome } from './useRayenFillStatus';
import { useRayenStaffingProposalActions } from './useRayenStaffingProposalActions';
import { hasPendingStaffingDecision } from '../domain/applyNursingShiftProposal';
import { useRayenClinicalFillRetry } from './useRayenClinicalFillRetry';
import { useRayenSyncRecordAccess } from './useRayenSyncRecordAccess';
import { useRayenCensusDiffApplication } from './useRayenCensusDiffApplication';
import { shouldPreservePostImportFlow } from '../domain/rayenPreviewClosePolicy';
import { useRayenImportCapture } from './useRayenImportCapture';
import type { PreparedRayenSyncContext } from './rayenSyncTemporalContext';
import { useRayenSyncExecutionController } from './useRayenSyncExecutionController';
import {
  isRayenSyncExecutionActive,
  isRayenSyncExecutionCancellableBeforeCommit,
} from './rayenSyncExecutionState';
import { createRayenSyncPersistenceQueue } from './rayenSyncPersistenceQueue';
import { useRayenImportConfirmation } from './useRayenImportConfirmation';
import type { RayenStructuralReplan } from './rayenStructuralConvergence';
import { useRayenStaffingProposalReview } from './useRayenStaffingProposalReview';
import {
  isClinicalRetryToken,
  type ClinicalFillRequest,
  type ClinicalRetryToken,
  type ClinicalStageResult,
} from '../contracts/clinicalStageResult';
import { isConfirmedRayenCensusHandoff } from './rayenCensusPersistenceGuard';
import type { DailyRecordWriteLease } from '@/services/repositories/dailyRecordWriteCoordinator';
import { createRayenSyncRequestController } from './rayenSyncRequestLifecycle';

/** Owns and cancels the single extension request associated with the mounted import flow. */
const useRayenSyncRequestController = () => {
  const [controller] = useState(createRayenSyncRequestController);
  const cancel = useCallback(() => controller.cancel(), [controller]);
  useEffect(() => cancel, [cancel]);
  return { controller, cancel };
};

/** Loaded with the sync run, not with the census button. */
const loadInvalidEpisodeIds = async () =>
  (await import('@/services/census/invalidClinicalEpisodeService')).loadInvalidClinicalEpisodeIds();

export interface RayenImportEngineInput {
  selectedDate?: string;
  policy: RayenImportPolicy;
  policyStatus: RayenImportPolicyStatus;
}

export const useRayenImportEngine = ({
  selectedDate: selectedCensusDate,
  policy,
  policyStatus,
}: RayenImportEngineInput) => {
  const queryClient = useQueryClient();
  // Automatic discovery does not confer the evidence bonus of a manually curated roster. The
  // roster has one row per person, so two Eloísa IDs that spell alike stay two people.
  const nurses = useNursesQuery();
  const tens = useTensQuery();
  const nursesList = useMemo(
    () => savedStaffRows(nurses.manualData ?? [], nurses.identities, 'nurse'),
    [nurses.manualData, nurses.identities]
  );
  const tensList = useMemo(
    () => savedStaffRows(tens.manualData ?? [], tens.identities, 'tens'),
    [tens.manualData, tens.identities]
  );
  const mode = policy.mode;
  const dailyRecordData = useDailyRecordData();
  const { currentUser, role } = useAuth();
  const { mutateAsync: saveDailyRecordMutation } = dailyRecordQuery.useSaveDailyRecordMutation();
  const { dailyRecord } = useRepositories();
  const isAdmin = isAdminAppRole(role);
  const [state, setStateFromReact] = useState<RayenImportState>(INITIAL_RAYEN_IMPORT_STATE);
  const {
    execution,
    executionRef,
    keepsPreviewOpen,
    dispatchExecution,
    setImportStateCurrent: setState,
    finishClinicalSync,
    startClinicalRetry,
  } = useRayenSyncExecutionController({
    importState: state,
    setImportState: setStateFromReact,
  });
  const { controller: syncRequestController, cancel: clearSyncTimeout } =
    useRayenSyncRequestController();
  const preparedSyncContextRef = useRef<PreparedRayenSyncContext | null>(null);
  const structuralReplanRef = useRef<RayenStructuralReplan | null>(null);
  const structuralPersistenceExecutionKeysRef = useRef(new Set<string>());
  const clinicalRetryTokenRef = useRef<ClinicalRetryToken | null>(null);
  const persistenceQueueRef = useRef(createRayenSyncPersistenceQueue());
  const currentRecord = dailyRecordData.record as DailyRecord | null | undefined;
  const currentRecordRef = useRef(currentRecord);
  useEffect(() => {
    currentRecordRef.current = currentRecord;
  }, [currentRecord]);
  const { mutateAsync: patchDailyRecord } = dailyRecordQuery.usePatchDailyRecordMutation(
    currentRecord?.date ?? ''
  );
  const {
    loadCudyrIdentityContext,
    loadFreshClinicalRecord,
    loadAuthoritativeStructuralRecord,
    loadLocalStructuralRecord,
  } = useRayenSyncRecordAccess(dailyRecord);
  const syncActor = currentUser?.displayName || currentUser?.email || 'Usuario sin nombre';
  const saveRayenCensus = useCallback(
    (
      record: DailyRecord,
      expectedLastUpdated: string,
      writeLease: DailyRecordWriteLease,
      baseRecord: DailyRecord
    ) =>
      saveDailyRecordMutation({
        authoringSession: captureAuthoringSession(),
        record,
        baseRecord,
        expectedLastUpdated,
        requireConfirmedRecord: true,
        rayenStructuralWriteGuard: true,
        dailyRecordWriteLease: writeLease,
      }),
    [saveDailyRecordMutation]
  );
  const runSerializedPersistence = useCallback(<T>(operation: () => Promise<T>): Promise<T> => {
    return persistenceQueueRef.current.run(operation);
  }, []);
  const {
    startRun,
    ensureRun,
    getRun,
    recordRunPerformance,
    applyRunToRecord,
    completeRun,
    failRun,
    cancelRun,
  } = useRayenSyncAudit({
    currentRecordRef,
    patchDailyRecord,
    loadDailyRecord: loadFreshClinicalRecord,
    actor: syncActor,
  });
  const failRunSerialized = useCallback(
    (...args: Parameters<typeof failRun>) => runSerializedPersistence(() => failRun(...args)),
    [failRun, runSerializedPersistence]
  );
  const completeRunSerialized = useCallback(
    (...args: Parameters<typeof completeRun>) =>
      runSerializedPersistence(() => completeRun(...args)),
    [completeRun, runSerializedPersistence]
  );
  const selectedDate = selectedCensusDate ?? currentRecord?.date;
  const selectedDateRef = useRef(selectedDate);
  useEffect(() => {
    // Cancel from the selected date before its replacement record loads; same-date refetches stay inert.
    if (!selectedDate) return;
    const previousDate = selectedDateRef.current;
    selectedDateRef.current = selectedDate;
    if (!previousDate || previousDate === selectedDate) return;
    const stage = executionRef.current.stage;
    const cancellableBeforeCommit = isRayenSyncExecutionCancellableBeforeCommit(stage);
    if (isRayenSyncExecutionActive(stage) && !cancellableBeforeCommit) {
      // After persistence starts, a route change only hides the old-day view; convergence continues.
      setState(previous => ({ ...previous, isPreviewOpen: false }));
      return;
    }
    clearSyncTimeout();
    preparedSyncContextRef.current = null;
    structuralReplanRef.current = null;
    dispatchExecution({ type: 'cancel' });
    dispatchExecution({ type: 'reset' });
    setState(INITIAL_RAYEN_IMPORT_STATE);
    if (cancellableBeforeCommit) cancelRun();
  }, [cancelRun, clearSyncTimeout, dispatchExecution, executionRef, selectedDate, setState]);
  const applyDiff = useRayenCensusDiffApplication({
    ensureRun,
    applyRunToRecord,
    saveDailyRecord: saveRayenCensus,
    checkpointRepository: dailyRecord,
    queryClient,
    loadAuthoritativeRecord: loadAuthoritativeStructuralRecord,
    loadLocalRecord: loadLocalStructuralRecord,
    recordRunPerformance,
  });
  const { applyHistoricalCudyrEnforcedBatch } = useHistoricalCudyrPersistence({
    dailyRecord,
    role,
  });
  const {
    staffingProposal,
    setStaffingProposal,
    isStaffingProposalBusy,
    setIsStaffingProposalBusy,
    staffingProposalError,
    setStaffingProposalError,
    refreshStaffingProposal,
  } = useRayenStaffingProposalReview({
    currentRecord,
    currentRecordRef,
    isAdmin,
    nurseCatalog: nursesList,
    tensCatalog: tensList,
    loadFreshClinicalRecord,
  });
  const fillClinicalData = useRayenClinicalFill({
    nurseCatalog: nursesList,
    tensCatalog: tensList,
    loadDailyRecord: loadAuthoritativeStructuralRecord,
    loadCudyrIdentityContext,
    applyHistoricalCudyrEnforcedBatch,
    completeRun: completeRunSerialized,
    onStaffingProposal: () => undefined,
    createId: () => crypto.randomUUID(),
    recordRunPerformance,
  });
  const runClinicalStage = useCallback(
    async (request: ClinicalFillRequest): Promise<ClinicalStageResult> => {
      const result = await fillClinicalData(request);
      const source = isClinicalRetryToken(request) ? request.source : request;
      const runId = isConfirmedRayenCensusHandoff(source) ? source.runId : source.rayenSync?.runId;
      const isCurrentRun =
        Boolean(runId) &&
        executionRef.current.stage?.type === 'syncing_clinical' &&
        (executionRef.current.context?.runId ?? executionRef.current.pending?.runId) === runId;
      if (!isCurrentRun) return result;
      clinicalRetryTokenRef.current = result.status === 'complete' ? null : (result.retry ?? null);
      finishClinicalSync(result, runId);
      return result;
    },
    [executionRef, fillClinicalData, finishClinicalSync]
  );
  const previewSnapshot = useRayenSnapshotPreview({
    dailyRecord,
    isAdmin,
    setState,
    dispatchExecution,
    executionRef,
    selectedDateRef,
    clearSyncTimeout,
    applyDiff,
    runClinicalStage,
    failRun: failRunSerialized,
    ensureRun,
    getRun,
    recordRunPerformance,
    preparedSyncContextRef,
    structuralReplanRef,
    structuralPersistenceExecutionKeysRef,
    runSerializedPersistence,
    loadAuthoritativeStructuralRecord,
    loadInvalidEpisodeIds,
  });
  const triggerImport = useRayenImportCapture({
    currentRecord,
    selectedDate,
    policy,
    policyStatus,
    dispatchExecution,
    executionRef,
    setState,
    setStaffingProposal,
    setStaffingProposalError,
    clearSyncTimeout,
    syncRequestController,
    preparedSyncContextRef,
    loadFreshRecord: loadAuthoritativeStructuralRecord,
    startRun,
    failRun: failRunSerialized,
    cancelRun,
    recordRunPerformance,
    previewSnapshot,
  });
  const retryClinicalFill = useRayenClinicalFillRetry({
    currentRecord,
    currentRecordRef,
    runClinicalStage,
    retryTokenRef: clinicalRetryTokenRef,
    setState,
    onStart: record => {
      const runId = record.rayenSync?.runId;
      if (!runId || !startClinicalRetry(runId, record.date)) return false;
      recordRunPerformance({ coordination: { clinicalRetries: 1 } }, runId);
      return true;
    },
  });
  const { confirm: confirmStaffingProposal, dismiss: dismissStaffingProposal } =
    useRayenStaffingProposalActions({
      proposal: staffingProposal,
      setProposal: setStaffingProposal,
      isBusy: isStaffingProposalBusy,
      setIsBusy: setIsStaffingProposalBusy,
      setError: setStaffingProposalError,
      currentRecordRef,
      isAdmin,
      dailyRecord,
      queryClient,
    });
  const confirm = useRayenImportConfirmation({
    currentRecord,
    currentRecordRef,
    state,
    setState,
    executionRef,
    dispatchExecution,
    preparedSyncContextRef,
    structuralReplanRef,
    structuralPersistenceExecutionKeysRef,
    selectedDateRef,
    dailyRecord,
    queryClient,
    isAdmin,
    ensureRun,
    failRun: failRunSerialized,
    recordRunPerformance,
    applyDiff,
    runClinicalStage,
    loadAuthoritativeStructuralRecord,
    runSerializedPersistence,
  });
  const cancel = useCallback(() => {
    const stage = executionRef.current.stage;
    const cancellableBeforeCommit = isRayenSyncExecutionCancellableBeforeCommit(stage);
    if (stage && !cancellableBeforeCommit) {
      // Closing the presentation cannot rewrite an already committed, terminal or post-commit
      // outcome as cancelled. Its truthful result remains available in the toolbar and history.
      setState(previous => ({ ...previous, isPreviewOpen: false }));
      return;
    }
    const runId = executionRef.current.context?.runId ?? executionRef.current.pending?.runId;
    if (cancellableBeforeCommit) {
      dispatchExecution({ type: 'cancel', runId });
      clearSyncTimeout();
      preparedSyncContextRef.current = null;
      structuralReplanRef.current = null;
    }
    if (!cancellableBeforeCommit && shouldPreservePostImportFlow(state.diff, state.result)) {
      setState(prev => ({ ...prev, isPreviewOpen: false }));
      return;
    }
    if (cancellableBeforeCommit) {
      invalidateRayenFillAttempt();
      cancelRun();
    }
    if (staffingProposal && hasPendingStaffingDecision(staffingProposal))
      reportRayenStaffingOutcome('declined');
    setStaffingProposal(null);
    setStaffingProposalError(null);
    setState(prev => ({ ...prev, isPreviewOpen: false }));
  }, [
    cancelRun,
    clearSyncTimeout,
    dispatchExecution,
    executionRef,
    setState,
    setStaffingProposal,
    setStaffingProposalError,
    staffingProposal,
    state.diff,
    state.result,
  ]);
  return useMemo(
    () => ({
      mode,
      /**
       * Estado real de la política global. Ningún intento (manual o automático)
       * puede consumirse antes de `ready`: la suscripción parte en `loading` y
       * la compuerta de captura rechaza todo lo que llegue antes, gastando la
       * solicitud de arranque del día en un error inmediato.
       */
      policyStatus,
      /** Razón por la que la política impide sincronizar, o null. */
      policyBlockReason: resolveRayenPolicyBlockMessage(policyStatus),
      execution,
      diff: state.diff,
      isPreviewOpen: state.isPreviewOpen && keepsPreviewOpen,
      result: state.result,
      error: state.error,
      errorTechnicalDetail: visibleErrorTechnicalDetail(state, isAdmin),
      /** Only the administrator reads technical texts, like the raw reason of a refused send. */
      isAdmin,
      staffingProposal,
      isStaffingProposalBusy,
      staffingProposalError,
      refreshStaffingProposal,
      triggerImport,
      retryClinicalFill,
      previewSnapshot,
      confirm,
      cancel,
      confirmStaffingProposal,
      dismissStaffingProposal,
    }),
    [
      mode,
      policyStatus,
      execution,
      keepsPreviewOpen,
      state,
      isAdmin,
      staffingProposal,
      isStaffingProposalBusy,
      staffingProposalError,
      refreshStaffingProposal,
      triggerImport,
      retryClinicalFill,
      previewSnapshot,
      confirm,
      cancel,
      confirmStaffingProposal,
      dismissStaffingProposal,
    ]
  );
};

export type RayenImportEngineValue = ReturnType<typeof useRayenImportEngine>;
