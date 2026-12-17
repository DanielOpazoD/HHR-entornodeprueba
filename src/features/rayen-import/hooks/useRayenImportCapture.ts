import { loadClinicalFillTools } from './clinicalFillStageSteps';
import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { onSessionChange } from '@/services/session/sessionStorageTransition';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import type { NursingStaffingProposal } from '../contracts/nursingShiftInference';
import type { RayenSyncRun } from '../domain/rayenSyncHistory';
import type { RayenCensusSnapshot, RayenSyncBundle } from '../contracts/rayenSnapshot';
import type { RayenExtensionHealthState } from './useRayenExtensionHealth';
import { resetRayenFillProgress } from './useRayenFillStatus';
import {
  INITIAL_RAYEN_IMPORT_STATE,
  getRayenImportErrorMessage,
  type RayenImportState,
} from './rayenImportState';
import type { RayenSyncRequestController } from './rayenSyncRequestLifecycle';
import type {
  RayenCaptureFailureCheck,
  RayenSyncFailureReason,
  RayenSyncPerformanceDelta,
  RayenSyncReviewRequirement,
} from '@/types/domain/rayenSync';

export interface CapturePreparationLock {
  lockId: symbol;
  selectedDate: string;
}

export interface RayenImportCaptureOptions {
  /** Only this attempt's HHR read. The temporal context verifies its date before capture. */
  census?: Promise<DailyRecord>;
  /** Tightens one attempt to require human review without changing the global policy. */
  reviewRequirement?: RayenSyncReviewRequirement;
}

/**
 * What a capture attempt did with the operator's intent.
 * - `started`: a run exists (even if it failed right away); the day carries evidence of the attempt.
 * - `already_running`: an equivalent execution is in flight; the intent is redundant.
 * - `blocked`: nothing was recorded (sources unavailable, policy still loading, previous
 *   clinical fill finishing, census not loaded yet). The caller may keep the intent and retry when the blocker clears.
 */
export type RayenImportTriggerOutcome = 'started' | 'already_running' | 'blocked';
import type { RayenImportPolicy } from '../settings/rayenImportSettings';
import { resolveRayenPolicyBlockMessage, type RayenImportPolicyStatus } from './useRayenImportMode';
import {
  createRayenSyncExecutionContext,
  prepareRayenSyncTemporalContext,
  type PreparedRayenSyncContext,
} from './rayenSyncTemporalContext';
import { toIsoReportDate } from './reportDateHelpers';
import {
  isRayenSyncExecutionCancellableBeforeCommit,
  isRayenSyncExecutionCurrent,
  isRayenSyncExecutionSettled,
  type RayenSyncExecutionAction,
  type RayenSyncExecutionState,
} from './rayenSyncExecutionState';
import { useRayenImportCaptureSubscriptions } from './useRayenImportCaptureSubscriptions';

interface UseRayenImportCaptureInput {
  currentRecord: DailyRecord | null | undefined;
  /** Route-selected census date; it changes before the matching record finishes loading. */
  selectedDate?: string;
  policy: RayenImportPolicy;
  policyStatus: RayenImportPolicyStatus;
  dispatchExecution?: Dispatch<RayenSyncExecutionAction>;
  executionRef: RefObject<RayenSyncExecutionState>;
  setState: Dispatch<SetStateAction<RayenImportState>>;
  setStaffingProposal: Dispatch<SetStateAction<NursingStaffingProposal | null>>;
  setStaffingProposalError: Dispatch<SetStateAction<string | null>>;
  syncRequestController: RayenSyncRequestController;
  preparedSyncContextRef: RefObject<PreparedRayenSyncContext | null>;
  loadFreshRecord: (date: string) => Promise<DailyRecord>;
  startRun: (
    health?: RayenExtensionHealthState,
    performance?: RayenSyncPerformanceDelta,
    policy?: RayenImportPolicy,
    reviewRequirement?: RayenImportCaptureOptions['reviewRequirement']
  ) => RayenSyncRun;
  failRun: (
    reason: RayenSyncFailureReason,
    runId?: string,
    error?: unknown,
    captureCheck?: RayenCaptureFailureCheck
  ) => Promise<void>;
  cancelRun?: () => void;
  recordRunPerformance: (delta: RayenSyncPerformanceDelta, runId?: string) => void;
  previewSnapshot: (
    snapshot: RayenCensusSnapshot,
    bundle: RayenSyncBundle,
    runId: string,
    requestId: string
  ) => void;
}

/** Owns the preflight, preparation lock and request lifecycle for one Eloísa capture flow. */
export const useRayenImportCapture = ({
  currentRecord,
  selectedDate: routeSelectedDate,
  policy,
  policyStatus,
  dispatchExecution = () => undefined,
  executionRef,
  setState,
  setStaffingProposal,
  setStaffingProposalError,
  syncRequestController,
  preparedSyncContextRef,
  loadFreshRecord,
  startRun,
  failRun,
  cancelRun,
  recordRunPerformance,
  previewSnapshot,
}: UseRayenImportCaptureInput) => {
  const capturePreparationLockRef = useRef<CapturePreparationLock | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // This lock exists only before the request starts; committed work keeps converging.
      if (capturePreparationLockRef.current) dispatchExecution({ type: 'cancel' });
      capturePreparationLockRef.current = null;
    };
  }, [dispatchExecution]);

  useEffect(
    () =>
      onSessionChange(() => {
        const { stage } = executionRef.current;
        // Preparation has its own session guard. Never cancel a write that already started.
        if (
          !preparedSyncContextRef.current ||
          !isRayenSyncExecutionCancellableBeforeCommit(stage)
        ) {
          return;
        }
        syncRequestController.cancel();
        preparedSyncContextRef.current = null;
        dispatchExecution({ type: 'cancel' });
        setState(INITIAL_RAYEN_IMPORT_STATE);
      }),
    [syncRequestController, dispatchExecution, executionRef, preparedSyncContextRef, setState]
  );

  const startCaptureRequest = useCallback(
    ({ range, selectedDate }: PreparedRayenSyncContext, runId: string): string => {
      const requestId = syncRequestController.start(range.dateStart, range.dateEnd, runId, () => {
        // A capture timer owns only the wait for that response, never later review or
        // persistence. Derive this guard from the stage rather than a parallel UI flag.
        if (
          executionRef.current.stage?.type !== 'capturing' ||
          !isRayenSyncExecutionCurrent(executionRef.current, {
            runId: runId,
            requestId,
            selectedDate,
          })
        ) {
          return;
        }
        dispatchExecution({
          type: 'transition',
          runId: runId,
          requestId,
          selectedDate,
          stage: { type: 'failed' },
        });
        preparedSyncContextRef.current = null;
        recordRunPerformance({ counters: { timeouts: 1 } }, runId);
        void failRun('snapshot_timeout', runId, undefined, 'capture_no_answer');
        setState(previous => ({
          ...previous,
          error:
            'Eloísa tardó en entregar la lectura. Verifica que ambas fuentes sigan conectadas y vuelve a sincronizar.',
        }));
      });
      return requestId;
    },
    [
      dispatchExecution,
      executionRef,
      failRun,
      preparedSyncContextRef,
      recordRunPerformance,
      setState,
      syncRequestController,
    ]
  );

  useRayenImportCaptureSubscriptions({
    mountedRef,
    dispatchExecution,
    executionRef,
    setState,
    syncRequestController,
    preparedSyncContextRef,
    startCaptureRequest,
    failRun,
    recordRunPerformance,
    previewSnapshot,
  });

  return useCallback(
    async (
      health: RayenExtensionHealthState,
      performance?: RayenSyncPerformanceDelta,
      options?: RayenImportCaptureOptions
    ): Promise<RayenImportTriggerOutcome> => {
      if (!mountedRef.current) return 'blocked';
      const requestedSelectedDate =
        routeSelectedDate ?? (currentRecord ? toIsoReportDate(currentRecord) : 'no-record');
      const activeExecution = executionRef.current;
      if (activeExecution && !isRayenSyncExecutionSettled(activeExecution.stage)) {
        const activeSelectedDate =
          activeExecution.context?.selectedDate ?? activeExecution.pending?.selectedDate;
        // Repeated clicks for one date are idempotent. A different selected date may supersede
        // only pre-commit work; once structural persistence starts, its correlated execution must
        // converge even if the operator navigates elsewhere.
        if (
          activeSelectedDate === requestedSelectedDate ||
          !isRayenSyncExecutionCancellableBeforeCommit(activeExecution.stage)
        ) {
          return 'already_running';
        }
        const activeRunId = activeExecution.context?.runId ?? activeExecution.pending?.runId;
        syncRequestController.cancel();
        preparedSyncContextRef.current = null;
        dispatchExecution({ type: 'cancel', runId: activeRunId });
        cancelRun?.();
      }
      const activeLock = capturePreparationLockRef.current;
      if (
        activeLock?.selectedDate === requestedSelectedDate &&
        executionRef.current.stage?.type !== 'cancelled'
      ) {
        return 'already_running';
      }
      const preparationLock: CapturePreparationLock = {
        lockId: Symbol('rayen-capture-preparation'),
        selectedDate: requestedSelectedDate,
      };
      capturePreparationLockRef.current = preparationLock;
      try {
        // A new user attempt owns the presentation immediately, even if preflight fails before a
        // run/request can be created. Otherwise a prior terminal state can hide the new error.
        dispatchExecution({ type: 'reset' });
        syncRequestController.cancel();
        preparedSyncContextRef.current = null;
        if (policyStatus !== 'ready') {
          setState(previous => ({
            ...previous,
            result: null,
            hasSkippedItems: false,
            // Solo 'loading' llega aquí sin razón de bloqueo: el botón no se deshabilita
            // mientras carga, así que el clic prematuro merece su propio mensaje, no un silencio.
            error:
              resolveRayenPolicyBlockMessage(policyStatus) ??
              'La política global de sincronización aún se está cargando. Reintenta en unos segundos.',
          }));
          return 'blocked';
        }
        if (!health.canSync) {
          setState(previous => ({
            ...previous,
            result: null,
            hasSkippedItems: false,
            error: null,
          }));
          return 'blocked';
        }
        if (!resetRayenFillProgress()) {
          setState(previous => ({
            ...previous,
            result: null,
            hasSkippedItems: false,
            error:
              'La revisión clínica anterior todavía está terminando. Espera un momento antes de sincronizar nuevamente.',
          }));
          return 'blocked';
        }
        setStaffingProposal(null);
        setStaffingProposalError(null);
        if (!currentRecord || toIsoReportDate(currentRecord) !== requestedSelectedDate) {
          setState(previous => ({
            ...previous,
            result: null,
            hasSkippedItems: false,
            error: currentRecord
              ? 'El censo seleccionado todavía está cargando. Espera un momento antes de sincronizar.'
              : 'No hay un censo cargado para sincronizar.',
          }));
          return 'blocked';
        }
        const run = startRun(health, performance, policy, options?.reviewRequirement);
        const selectedDate = toIsoReportDate(currentRecord);
        dispatchExecution({ type: 'prepare', runId: run.id, selectedDate });
        const session = guardAuthoringSession();
        const isPreparationCurrent = (): boolean => {
          const ownsLock = capturePreparationLockRef.current === preparationLock;
          const current = mountedRef.current && ownsLock && session.isCurrent();
          if (!current && ownsLock) dispatchExecution({ type: 'cancel', runId: run.id });
          return (
            current &&
            isRayenSyncExecutionCurrent(executionRef.current, { runId: run.id, selectedDate })
          );
        };

        setState(previous => ({
          ...previous,
          diff: null,
          isPreviewOpen: false,
          result: null,
          hasSkippedItems: false,
          error: null,
        }));

        // Fetch code while the selected day loads. Only a confirmed census can start clinical reads.
        void Promise.all([
          import('@/services/storage/firestore/dailyRecordAuthorityTransport'),
          import('../clinicalFillRunner'),
          loadClinicalFillTools(),
          import('../services/cudyrArchiveQueue'),
          import('@/services/storage/sync/enqueueStandaloneSyncTask'),
        ]).catch(() => undefined);
        let preparedContext: PreparedRayenSyncContext;
        try {
          preparedContext = await prepareRayenSyncTemporalContext({
            displayedRecord: currentRecord,
            runId: run.id,
            loadFreshRecord: date => options?.census ?? loadFreshRecord(date),
          });
          // Reject unsupported historical targets before starting the extension request. Keeping
          // this validation inside the preparation boundary also guarantees a terminal execution
          // state instead of leaving an orphan request in `preparing_context`.
          if (
            preparedContext.target.kind === 'unsupported' ||
            preparedContext.target.lookbackDays === null
          ) {
            throw new Error('Selecciona una fecha de censo válida, actual o pasada.');
          }
        } catch (error) {
          if (!isPreparationCurrent()) {
            return 'started';
          }
          dispatchExecution({
            type: 'transition',
            runId: run.id,
            selectedDate,
            stage: { type: 'failed' },
          });
          preparedSyncContextRef.current = null;
          void failRun('snapshot_error', run.id);
          setState(previous => ({
            ...previous,
            result: null,
            hasSkippedItems: false,
            error: getRayenImportErrorMessage(error),
          }));
          return 'started';
        }

        // The selected date or active execution may have changed while the authoritative census
        // was loading. Never start an extension request for an obsolete temporal context.
        if (!isPreparationCurrent()) {
          return 'started';
        }

        preparedSyncContextRef.current = preparedContext;
        recordRunPerformance(
          {
            coordination: {
              target: preparedContext.target.kind === 'current' ? 'current' : 'historical',
            },
          },
          run.id
        );
        const requestId = startCaptureRequest(preparedContext, run.id);
        dispatchExecution({
          type: 'activate',
          context: createRayenSyncExecutionContext(preparedContext, requestId, policy),
        });
        recordRunPerformance({ counters: { requests: 1 } }, run.id);
        return 'started';
      } finally {
        // An obsolete preparation can finish after a newer selected date has acquired the lock.
        // Never release the newer execution's lock from the older callback.
        if (capturePreparationLockRef.current?.lockId === preparationLock.lockId) {
          capturePreparationLockRef.current = null;
        }
      }
    },
    [
      syncRequestController,
      cancelRun,
      currentRecord,
      dispatchExecution,
      failRun,
      executionRef,
      loadFreshRecord,
      preparedSyncContextRef,
      recordRunPerformance,
      routeSelectedDate,
      policy,
      policyStatus,
      setStaffingProposal,
      setStaffingProposalError,
      setState,
      startCaptureRequest,
      startRun,
    ]
  );
};
