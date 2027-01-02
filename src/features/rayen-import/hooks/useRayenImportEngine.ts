import { captureAuthoringSession } from '@/services/session/authoringSession';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useDailyRecordRecord } from '@/context/DailyRecordContext';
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
} from '../workflow/rayenImportState';
import { useRayenSyncAudit } from './useRayenSyncAudit';
import { createRayenClinicalFill } from '../workflow/rayenClinicalFill';
import { createRayenSnapshotPreview } from '../workflow/rayenSnapshotPreview';
import { useTreatingPhysicianCatalogSync } from './useTreatingPhysicianCatalogSync';
import { useNursesQuery, useTensQuery } from '@/hooks/useStaffQuery';
import { savedStaffRows } from '@/services/staff/eloisaStaffIdentity';
import { invalidateRayenFillAttempt, reportRayenStaffingOutcome } from './useRayenFillStatus';
import { useRayenStaffingProposalActions } from './useRayenStaffingProposalActions';
import { hasPendingStaffingDecision } from '../workflow/applyNursingShiftProposal';
import { createRayenSyncRecordAccess } from '../workflow/rayenSyncRecordAccess';
import { createRayenCensusDiffApplication } from '../workflow/rayenCensusDiffApplication';
import { shouldPreservePostImportFlow } from '../domain/rayenPreviewClosePolicy';
import { useRayenImportCapture } from './useRayenImportCapture';
import { useRayenSyncExecutionController } from './useRayenSyncExecutionController';
import {
  isRayenSyncExecutionActive,
  isRayenSyncExecutionCancellableBeforeCommit,
} from '../workflow/rayenSyncExecutionState';
import { createRayenSyncPersistenceQueue } from '../workflow/rayenSyncPersistenceQueue';
import { createRayenImportConfirmation } from '../workflow/rayenImportConfirmation';
import { useRayenStaffingProposalReview } from './useRayenStaffingProposalReview';
import type { HistoricalCudyrBatchItem } from '../contracts/clinicalFillContracts';
import {
  isClinicalRetryToken,
  type ClinicalFillRequest,
  type ClinicalStageResult,
} from '../contracts/clinicalStageResult';
import {
  isConfirmedRayenCensusHandoff,
  rayenStructuralSaveOptions,
} from '../workflow/rayenCensusPersistenceGuard';
import type { DailyRecordWriteLease } from '@/services/repositories/dailyRecordWriteCoordinator';
import { createRayenSyncRequestController } from '../workflow/rayenSyncRequestLifecycle';

/** Loaded with the sync run, not with the census button. */
const loadInvalidEpisodeIds = async () =>
  (
    await import('@/services/repositories/invalidClinicalEpisodeService')
  ).loadInvalidClinicalEpisodeIds();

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
  const currentRecord = useDailyRecordRecord() as DailyRecord | null | undefined;
  const { currentUser, role } = useAuth();
  const { mutateAsync: saveDailyRecordMutation } = dailyRecordQuery.useSaveDailyRecordMutation();
  const { dailyRecord } = useRepositories();
  const isAdmin = isAdminAppRole(role);
  const [state, setStateFromReact] = useState<RayenImportState>(INITIAL_RAYEN_IMPORT_STATE);
  const {
    execution,
    executionRef,
    handle: executionHandle,
    keepsPreviewOpen,
    dispatchExecution,
    setImportStateCurrent: setState,
    finishClinicalSync,
  } = useRayenSyncExecutionController({
    importState: state,
    setImportState: setStateFromReact,
  });
  const [syncRequestController] = useState(createRayenSyncRequestController);
  const clearSyncTimeout = syncRequestController.cancel;
  useEffect(() => clearSyncTimeout, [clearSyncTimeout]);
  const [{ run: runSerializedPersistence, runAuthored: runAuthoredPersistence }] = useState(
    createRayenSyncPersistenceQueue
  );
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
  } = useMemo(() => createRayenSyncRecordAccess(dailyRecord), [dailyRecord]);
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
        ...rayenStructuralSaveOptions,
        dailyRecordWriteLease: writeLease,
      }),
    [saveDailyRecordMutation]
  );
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
    loadDailyRecord: loadAuthoritativeStructuralRecord,
    actor: syncActor,
  });
  // Both capture the session before the queue: a run is filed or closed by whoever ran it.
  const failRunSerialized = useCallback(
    (...[reason, runId, error, captureCheck]: Parameters<typeof failRun>) =>
      runAuthoredPersistence(session => failRun(reason, runId, error, captureCheck, session)),
    [failRun, runAuthoredPersistence]
  );
  const completeRunSerialized = useCallback(
    (...[record, summary, staffing, runId, options]: Parameters<typeof completeRun>) =>
      runAuthoredPersistence(session =>
        completeRun(record, summary, staffing, runId, { ...options, session })
      ),
    [completeRun, runAuthoredPersistence]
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
    dispatchExecution({ type: 'cancel' });
    dispatchExecution({ type: 'reset' });
    setState(INITIAL_RAYEN_IMPORT_STATE);
    if (cancellableBeforeCommit) cancelRun();
  }, [cancelRun, clearSyncTimeout, dispatchExecution, executionRef, selectedDate, setState]);
  const applyDiff = useMemo(
    () =>
      createRayenCensusDiffApplication({
        ensureRun,
        applyRunToRecord,
        saveDailyRecord: saveRayenCensus,
        checkpointRepository: dailyRecord,
        queryClient,
        loadAuthoritativeRecord: loadAuthoritativeStructuralRecord,
        loadLocalRecord: loadLocalStructuralRecord,
        recordRunPerformance,
      }),
    [
      applyRunToRecord,
      dailyRecord,
      ensureRun,
      loadAuthoritativeStructuralRecord,
      loadLocalStructuralRecord,
      queryClient,
      recordRunPerformance,
      saveRayenCensus,
    ]
  );
  const applyHistoricalCudyrEnforcedBatch = useCallback(
    (
      sourceRecord: DailyRecord,
      censusDay: string,
      items: HistoricalCudyrBatchItem[],
      runId: string,
      checkSession?: () => void
    ) =>
      import('../workflow/applyHistoricalCudyr').then(
        ({ applyHistoricalCudyrBatchAuthoritatively }) => {
          checkSession?.();
          return applyHistoricalCudyrBatchAuthoritatively({
            checkSession,
            dailyRecord,
            sourceRecord,
            censusDay,
            items,
            role,
            runId,
          });
        }
      ),
    [dailyRecord, role]
  );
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
  const fillClinicalData = useMemo(
    () =>
      createRayenClinicalFill({
        nurseCatalog: nursesList,
        tensCatalog: tensList,
        loadDailyRecord: loadAuthoritativeStructuralRecord,
        loadCudyrIdentityContext,
        applyHistoricalCudyrEnforcedBatch,
        completeRun: completeRunSerialized,
        onStaffingProposal: () => undefined,
        createId: () => crypto.randomUUID(),
        recordRunPerformance,
      }),
    [
      applyHistoricalCudyrEnforcedBatch,
      completeRunSerialized,
      loadAuthoritativeStructuralRecord,
      loadCudyrIdentityContext,
      nursesList,
      recordRunPerformance,
      tensList,
    ]
  );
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
      finishClinicalSync(result, runId);
      return result;
    },
    [executionRef, fillClinicalData, finishClinicalSync]
  );
  const audit = useMemo(
    () => ({ ensureRun, failRun: failRunSerialized, recordRunPerformance }),
    [ensureRun, failRunSerialized, recordRunPerformance]
  );
  const persistence = useMemo(
    () => ({
      dailyRecord,
      isAdmin,
      setState,
      execution: executionHandle,
      selectedDateRef,
      applyDiff,
      runClinicalStage,
      audit,
      runSerializedPersistence,
      loadAuthoritativeStructuralRecord,
    }),
    [
      dailyRecord,
      isAdmin,
      setState,
      executionHandle,
      applyDiff,
      runClinicalStage,
      audit,
      runSerializedPersistence,
      loadAuthoritativeStructuralRecord,
    ]
  );
  const prepareTreatingPhysicianSnapshot = useTreatingPhysicianCatalogSync();
  const previewSnapshot = useCallback(
    (...args: Parameters<ReturnType<typeof createRayenSnapshotPreview>>) =>
      createRayenSnapshotPreview({
        persistence,
        clearSyncTimeout,
        getRun,
        loadInvalidEpisodeIds,
        prepareTreatingPhysicianSnapshot,
      })(...args),
    [clearSyncTimeout, getRun, persistence, prepareTreatingPhysicianSnapshot]
  );
  const triggerImport = useRayenImportCapture({
    currentRecord,
    selectedDate,
    policy,
    policyStatus,
    execution: executionHandle,
    setState,
    setStaffingProposal,
    setStaffingProposalError,
    syncRequestController,
    loadFreshRecord: loadAuthoritativeStructuralRecord,
    startRun,
    failRun: failRunSerialized,
    cancelRun,
    recordRunPerformance,
    previewSnapshot,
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
  const confirm = useCallback(
    (...args: Parameters<ReturnType<typeof createRayenImportConfirmation>>) =>
      createRayenImportConfirmation({
        persistence,
        currentRecord,
        currentRecordRef,
        state: { diff: state.diff },
        queryClient,
      })(...args),
    [currentRecord, persistence, queryClient, state.diff]
  );
  const cancel = useCallback(() => {
    const { stage, context, pending } = executionRef.current;
    const cancellable = isRayenSyncExecutionCancellableBeforeCommit(stage);
    // Closing a committed preview must not cancel the clinical work still in progress.
    const hideOnly =
      !cancellable && (stage || shouldPreservePostImportFlow(state.diff, state.result));
    setState(prev => ({ ...prev, isPreviewOpen: false }));
    if (hideOnly) return;
    if (cancellable) {
      dispatchExecution({ type: 'cancel', runId: context?.runId ?? pending?.runId });
      clearSyncTimeout();
      invalidateRayenFillAttempt();
      cancelRun();
    }
    if (staffingProposal && hasPendingStaffingDecision(staffingProposal))
      reportRayenStaffingOutcome('declined');
    setStaffingProposal(null);
    setStaffingProposalError(null);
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
      previewSnapshot,
      confirm,
      cancel,
      confirmStaffingProposal,
      dismissStaffingProposal,
    ]
  );
};

export type RayenImportEngineValue = ReturnType<typeof useRayenImportEngine>;
