import { loadClinicalFillTools } from './clinicalFillStageSteps';
import { countStructuralConflicts } from '../domain/censusImportDiffFactory';
import { useCallback, type Dispatch } from 'react';
import type { RayenCensusSnapshot, RayenSyncBundle } from '../contracts/rayenSnapshot';
import { describeRayenPlanningFailure, type RayenImportState } from './rayenImportState';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { logError } from '@/services/utils/errorService';
import { defaultMonotonicNow, elapsedMilliseconds } from '../domain/rayenSyncPerformance';
import { useTreatingPhysicianCatalogSync } from './useTreatingPhysicianCatalogSync';
import { buildRayenCapturePerformance } from '../domain/rayenSyncSourceQuality';
import {
  isRayenSyncExecutionCurrent,
  type RayenSyncExecutionAction,
  type RayenSyncExecutionOutcome,
  type RayenSyncStage,
} from './rayenSyncExecutionState';
import {
  canSyncWithoutMovementConfirmation,
  resolveRayenSnapshotPlanningStage,
} from './rayenSnapshotPlanningDecision';
import type { UseRayenSnapshotPreviewInput } from './rayenSnapshotPreviewContracts';
import type { prepareRayenStructuralPlan } from './prepareRayenStructuralPlan';
import { persistRayenStructureThenClinical } from './rayenSnapshotPersistenceExecution';
import {
  matchesRayenStructuralReplan,
  startRayenStructuralReviewTiming,
} from './rayenStructuralConvergence';
import {
  createRayenPlanningMetrics,
  prepareRayenSnapshotEvidence,
} from './rayenSnapshotPreviewPreparation';
import { getPreviousDay } from '@/utils/clinicalDayUtils';
import { RayenPlanningStop } from '../domain/rayenPlanningStop';
import { raceWithTimeout } from '../domain/raceWithTimeout';

interface RayenSnapshotExecutionIdentity {
  runId: string;
  requestId: string;
  selectedDate?: string;
}

const createRayenSnapshotExecutionReporter = (
  dispatch: Dispatch<RayenSyncExecutionAction>,
  identity: RayenSnapshotExecutionIdentity
) => ({
  transition(stage: RayenSyncStage) {
    dispatch({ type: 'transition', ...identity, stage });
  },
  recordOutcome(outcome: Partial<RayenSyncExecutionOutcome>) {
    dispatch({ type: 'record_outcome', ...identity, ...outcome });
  },
});

const PLANNING_INPUT_TIMEOUT_MS = 30_000;
const INVALID_EPISODE_LOAD_ERROR =
  'La lista de pacientes no válidos todavía no se leyó. Revisa la conexión y vuelve a intentar.';

export const useRayenSnapshotPreview = ({
  persistence,
  clearSyncTimeout,
  getRun,
  loadInvalidEpisodeIds,
}: UseRayenSnapshotPreviewInput) => {
  const prepareTreatingPhysicianSnapshot = useTreatingPhysicianCatalogSync();
  return useCallback(
    async (
      snapshot: RayenCensusSnapshot,
      bundle: RayenSyncBundle,
      requestedRunId: string,
      requestId: string
    ) => {
      const {
        dailyRecord,
        isAdmin,
        setState,
        dispatchExecution,
        executionRef,
        selectedDateRef,
        failRun,
        ensureRun,
        recordRunPerformance,
        preparedSyncContextRef,
        structuralReplanRef,
        monotonicNow = defaultMonotonicNow,
      } = persistence;
      const run = requestedRunId ? getRun(requestedRunId) : ensureRun();
      if (!run) return;
      const requestIdentity = { runId: run.id, requestId };
      if (!isRayenSyncExecutionCurrent(executionRef.current, requestIdentity)) return;
      clearSyncTimeout();
      const preparedContext = preparedSyncContextRef.current;
      if (!preparedContext || preparedContext.runId !== run.id) {
        createRayenSnapshotExecutionReporter(dispatchExecution, {
          runId: run.id,
          requestId,
        }).transition({ type: 'failed' });
        preparedSyncContextRef.current = null;
        void failRun('apply_failed', run.id).catch(() => undefined);
        setState(prev => ({
          ...prev,
          error:
            'La fecha y el turno de esta sincronización quedaron por confirmar. Vuelve a sincronizar.',
        }));
        return;
      }
      const authoritativeBaseRecord = preparedContext.record;
      structuralReplanRef.current = null;
      const executionIdentity = {
        runId: run.id,
        requestId,
        selectedDate: preparedContext.selectedDate,
      };
      if (!isRayenSyncExecutionCurrent(executionRef.current, executionIdentity)) return;
      const session = guardAuthoringSession();
      // A late result belongs only to the session and execution that requested it.
      const ownsPlanning = () =>
        isRayenSyncExecutionCurrent(executionRef.current, executionIdentity) && session.isCurrent();
      const execution = createRayenSnapshotExecutionReporter(dispatchExecution, executionIdentity);
      execution.transition({ type: 'planning_structure' });
      const stopPlanning = (failure: Pick<RayenImportState, 'error' | 'errorTechnicalDetail'>) => {
        execution.transition({ type: 'failed' });
        preparedSyncContextRef.current = null;
        void failRun('apply_failed', run.id).catch(() => undefined);
        setState(prev => ({ ...prev, ...failure }));
      };
      const metrics = createRayenPlanningMetrics();
      const evidence = prepareRayenSnapshotEvidence(preparedContext, snapshot, bundle);
      if (!evidence.valid) {
        stopPlanning({ error: evidence.error });
        return;
      }
      // Load code while planning either path. Only a confirmed commit can start clinical reads.
      void Promise.all([import('../clinicalFillRunner'), loadClinicalFillTools()])
        .then(() =>
          Promise.all([
            import('../services/cudyrArchiveQueue'),
            import('@/services/storage/sync/enqueueStandaloneSyncTask'),
          ])
        )
        .catch(() => undefined);
      const { snapshot: planningSnapshot, saveDiscoveries } =
        prepareTreatingPhysicianSnapshot(snapshot);
      recordRunPerformance(
        buildRayenCapturePerformance(
          snapshot,
          planningSnapshot,
          elapsedMilliseconds(Date.parse(run.startedAt)),
          bundle.captureTimingsMs,
          bundle.captureRetries
        ),
        run.id
      );
      // Exclusions and yesterday's census are independent. Neither may be skipped on failure.
      const readExclusions = async () => {
        try {
          return await loadInvalidEpisodeIds();
        } catch {
          throw new RayenPlanningStop(INVALID_EPISODE_LOAD_ERROR);
        }
      };
      let structuralPlan: Awaited<ReturnType<typeof prepareRayenStructuralPlan>>;
      try {
        const [invalidEpisodeIds, previousCensus, { prepareRayenStructuralPlan }] =
          await metrics.measureEvidence(() =>
            raceWithTimeout(
              Promise.all([
                readExclusions(),
                evidence.isHistoricalDay
                  ? null
                  : dailyRecord.getAuthoritativeForDate(getPreviousDay(evidence.reportDate)),
                import('./prepareRayenStructuralPlan'),
              ]),
              PLANNING_INPUT_TIMEOUT_MS,
              () =>
                new RayenPlanningStop(
                  'La lectura del censo tardó más de lo esperado. Revisa la conexión y vuelve a intentar.'
                )
            )
          );
        if (!ownsPlanning()) return;
        structuralPlan = await prepareRayenStructuralPlan({
          baseRecord: authoritativeBaseRecord,
          planningSnapshot,
          bundle,
          isHistoricalDay: evidence.isHistoricalDay,
          reportDate: evidence.reportDate,
          dailyRecord,
          isAdmin,
          counters: metrics.counters,
          measureEvidence: metrics.measureEvidence,
          invalidEpisodeIds,
          previousCensus,
        });
      } catch (error) {
        // A failed evidence read or a refused reconstruction proposes nothing and saves nothing.
        if (!ownsPlanning()) return;
        const { unforeseen, ...failure } = describeRayenPlanningFailure(error);
        if (unforeseen) {
          logError(
            'Rayen structural planning failed',
            error instanceof Error ? error : new Error(String(error)),
            { operation: 'rayen_structural_planning' }
          );
        }
        stopPlanning(failure);
        return;
      }
      const { diff, replanDiff } = structuralPlan;
      if (!ownsPlanning()) return;
      // A rejected capture or a previous session must never change the shared catalog.
      saveDiscoveries?.();
      structuralReplanRef.current = {
        ...executionIdentity,
        clinicalDay: preparedContext.target.clinicalDay,
        replan: replanDiff,
      };
      recordRunPerformance(
        {
          stagesMs: {
            reconciliation: elapsedMilliseconds(metrics.reconciliationStartedAt),
            historicalEvidence: metrics.getHistoricalEvidenceMs(),
          },
          counters: metrics.counters,
        },
        run.id
      );
      const structuralConflictCount = countStructuralConflicts(diff);
      execution.recordOutcome({ structuralConflicts: structuralConflictCount });
      const canSyncAutomatically = canSyncWithoutMovementConfirmation(diff);
      if (canSyncAutomatically) {
        await persistRayenStructureThenClinical({
          ...persistence,
          identity: executionIdentity,
          session,
          afterReview: false,
          applyPreviousDays: false,
          preparePlan: () => ({
            base: authoritativeBaseRecord,
            diff,
            replanDiff,
            clinicalDay: preparedContext.target.clinicalDay,
          }),
        });
        // Clinical completion settles the execution; the commit published its review before that.
        return;
      }
      const isExecutionDateVisible =
        !selectedDateRef || selectedDateRef.current === executionIdentity.selectedDate;
      if (isExecutionDateVisible && ownsPlanning()) {
        setState({ diff, isPreviewOpen: true, result: null, hasSkippedItems: false, error: null });
      }
      const reviewStage = resolveRayenSnapshotPlanningStage(
        canSyncAutomatically,
        structuralConflictCount > 0
      );
      const replan = structuralReplanRef.current;
      if (
        (reviewStage.type === 'awaiting_review' || reviewStage.type === 'needs_review') &&
        matchesRayenStructuralReplan(replan, executionIdentity)
      ) {
        structuralReplanRef.current = startRayenStructuralReviewTiming(replan, monotonicNow);
      }
      execution.transition(reviewStage);
    },
    [persistence, clearSyncTimeout, getRun, loadInvalidEpisodeIds, prepareTreatingPhysicianSnapshot]
  );
};
