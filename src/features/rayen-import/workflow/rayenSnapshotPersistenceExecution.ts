import type { RayenPersistenceContext } from './rayenSnapshotPreviewContracts';
import { protectCensusDuringSync } from '@/hooks/useCensusSyncProtection';
import type { AuthoringSessionGuard } from '@/services/session/authoringSession';
import { raceWithTimeout } from '../domain/raceWithTimeout';
import { defaultMonotonicNow } from '../domain/rayenSyncPerformance';
import { classifyRayenApplyFailureReason } from '../observability/rayenSyncDiagnostics';
import { applyConfirmedRayenImport, isRayenStructuralPlanChangedError } from './confirmRayenImport';
import { getRayenImportErrorMessage } from './rayenImportState';
import {
  matchesRayenStructuralReplan,
  startRayenStructuralReviewTiming,
} from './rayenStructuralConvergence';
import {
  executeRayenStructuralPersistence,
  type RayenStructuralPersistenceOutcome,
} from './rayenStructuralCommitOutcome';
import {
  isRayenSyncExecutionCurrent,
  rayenSyncExecutionKey,
  type RayenSyncExecutionIdentity,
  type RayenSyncStage,
} from './rayenSyncExecutionState';
import type { ConfirmedRayenCensusApplyResult } from './rayenCensusDiffApplication';
import {
  buildSyncApplyFailureIncident,
  buildSyncIncidentsFromCommitOutcome,
  buildSyncIncidentsFromDiff,
} from '../domain/syncIncident';
import {
  consumeResolvedSyncIncidents,
  rememberPreviewSyncIncidents,
} from './syncIncidentMemoryStore';
import { recordSyncIncidents } from '@/services/admin/syncIncidentService';

export type CommittedRayenStructuralPersistenceOutcome = Exclude<
  RayenStructuralPersistenceOutcome,
  { kind: 'failed' }
>;

export type RayenStructuralPersistenceExecutionResult =
  | { kind: 'not_started' }
  | { kind: 'failed' }
  | { kind: 'committed'; outcome: CommittedRayenStructuralPersistenceOutcome };

interface RunRayenStructuralPersistenceLifecycleInput {
  executionKey: string;
  activeExecutionKeys: Set<string>;
  isCurrent: () => boolean;
  startPersistence: () => boolean | void;
  persist: Parameters<typeof executeRayenStructuralPersistence>[0];
  persistenceOptions?: Parameters<typeof executeRayenStructuralPersistence>[1];
  continueAfterCommit: (outcome: CommittedRayenStructuralPersistenceOutcome) => Promise<void>;
  finishFailedPersistence: (error: unknown) => void;
  /** Wall-clock ceiling for the structural write; the stage had none and could spin forever. */
  persistTimeoutMs?: number;
}

export const RAYEN_STRUCTURAL_PERSIST_TIMEOUT_MS = 90_000;

/** Message says "timeout" on purpose: the diagnostics classifier maps it to `source_timeout`. */
export const STRUCTURAL_PERSIST_TIMEOUT_MESSAGE =
  'Structural persist timeout: el guardado del censo superó los 90 s. Reintenta; si ya se guardó, la próxima sincronización lo confirmará.';

/** Owns the shared automatic, no-change, and confirmed structural persistence lifecycle. */
export const runRayenStructuralPersistenceLifecycle = async ({
  executionKey,
  activeExecutionKeys,
  isCurrent,
  startPersistence,
  persist,
  persistenceOptions,
  continueAfterCommit,
  finishFailedPersistence,
  persistTimeoutMs = RAYEN_STRUCTURAL_PERSIST_TIMEOUT_MS,
}: RunRayenStructuralPersistenceLifecycleInput): Promise<RayenStructuralPersistenceExecutionResult> => {
  if (!isCurrent() || activeExecutionKeys.has(executionKey)) return { kind: 'not_started' };
  activeExecutionKeys.add(executionKey);
  const release = protectCensusDuringSync();
  try {
    if (startPersistence() === false) return { kind: 'not_started' };
    let outcome: Awaited<ReturnType<typeof executeRayenStructuralPersistence>>;
    try {
      outcome = await raceWithTimeout(
        executeRayenStructuralPersistence(persist, persistenceOptions),
        persistTimeoutMs,
        () => Object.assign(new Error(STRUCTURAL_PERSIST_TIMEOUT_MESSAGE), { name: 'TimeoutError' })
      );
    } catch (error) {
      finishFailedPersistence(error);
      return { kind: 'failed' };
    }
    if (!outcome) return { kind: 'not_started' };
    if (outcome.kind === 'failed') {
      finishFailedPersistence(outcome.error);
      return { kind: 'failed' };
    }
    if (outcome.kind === 'requires_fresh_capture') {
      await continueAfterCommit(outcome);
      return { kind: 'committed', outcome };
    }
    try {
      await continueAfterCommit(outcome);
      return { kind: 'committed', outcome };
    } catch (error) {
      finishFailedPersistence(error);
      return { kind: 'failed' };
    }
  } finally {
    activeExecutionKeys.delete(executionKey);
    release();
  }
};

type ConfirmedRayenImportInput = Parameters<
  typeof applyConfirmedRayenImport<ConfirmedRayenCensusApplyResult>
>[0];

/** What one structural write applies; the reviewed route adds the person's resolutions. */
export type RayenStructuralWritePlan = Pick<
  ConfirmedRayenImportInput,
  'base' | 'diff' | 'replanDiff' | 'clinicalDay' | 'finalizeHistoricalDischarges'
>;

interface PersistRayenStructureThenClinicalInput extends RayenPersistenceContext {
  identity: RayenSyncExecutionIdentity;
  /**
   * The session that began this run. If it changes (another person, or a new generation), the run
   * stops in silence: nothing more is written, no clinical stage starts, no history is closed.
   */
  session: AuthoringSessionGuard;
  /**
   * A person confirmed the plan in the review modal. The modal closes while saving, stays closed
   * after the commit, and reopens to explain a failure. Without review it never opens to explain a
   * failure, and after the commit it stays open only for conflicts that remain to review.
   */
  afterReview: boolean;
  applyPreviousDays: boolean;
  /** Returns the plan to write, or null when this execution may no longer write it. */
  preparePlan: () => RayenStructuralWritePlan | null;
  monotonicNow?: () => number;
}

/**
 * The one route from a confirmed structural plan to its outcome, with or without review: write it,
 * then continue to the clinical stage, return a changed plan to review, or fail the run.
 */
export const persistRayenStructureThenClinical = async ({
  identity,
  session,
  afterReview,
  applyPreviousDays,
  preparePlan,
  execution: { ref: executionRef, dispatch: dispatchExecution, run: registry },
  setState,
  selectedDateRef,
  runSerializedPersistence,
  dailyRecord,
  isAdmin,
  audit: { ensureRun, failRun, recordRunPerformance },
  applyDiff,
  loadAuthoritativeStructuralRecord,
  runClinicalStage,
  monotonicNow = defaultMonotonicNow,
}: PersistRayenStructureThenClinicalInput): Promise<void> => {
  const { runId } = identity;
  const isCurrent = () =>
    session.isCurrent() && isRayenSyncExecutionCurrent(executionRef.current, identity);
  const isDateVisible = () => !selectedDateRef || selectedDateRef.current === identity.selectedDate;
  const transition = (stage: RayenSyncStage) =>
    dispatchExecution({ type: 'transition', ...identity, stage });
  let plan: RayenStructuralWritePlan | null = null;
  let structureCommitted = false;

  const continueAfterCommit = async (
    outcome: CommittedRayenStructuralPersistenceOutcome
  ): Promise<void> => {
    structureCommitted = true;
    // What is committed stays committed (its `applied` event included); the new session neither
    // continues A's run nor closes it.
    if (!session.isCurrent()) return;
    if (isCurrent()) {
      dispatchExecution({
        type: 'record_outcome',
        ...identity,
        committed: true,
        structuralConflicts: outcome.commit.structuralConflicts,
        skippedItems: outcome.commit.skippedItems,
      });
      if (isDateVisible()) {
        setState(previous => ({
          ...previous,
          diff: outcome.commit.diff,
          // After a review the person returns to the census: conflicts and pending corrections are
          // told by the review notice and the history, not by reopening the modal mid-clinical stage.
          isPreviewOpen: !afterReview && outcome.commit.structuralConflicts > 0,
          result: outcome.result,
          hasSkippedItems: outcome.commit.hasSkippedItems,
          error:
            outcome.kind === 'requires_fresh_capture'
              ? getRayenImportErrorMessage(outcome.error)
              : null,
        }));
      }
      transition({ type: 'syncing_clinical' });
    }
    const commitRecord = outcome.result?.record ?? plan?.base;
    const hasHistoricalFollowUp =
      outcome.commit?.hasHistoricalFollowUp ?? outcome.kind === 'requires_fresh_capture';
    const commitIncidents = buildSyncIncidentsFromCommitOutcome({
      runId,
      record: commitRecord,
      diff: outcome.commit?.diff,
      skipped: outcome.result?.skipped ?? [],
      hasHistoricalFollowUp,
    });
    const resolvedIncidents = commitRecord?.date
      ? consumeResolvedSyncIncidents({
          runId,
          censusDate: commitRecord.date,
          remainingConflicts: outcome.commit?.diff?.conflicts ?? [],
          skipped: outcome.result?.skipped ?? [],
          hasHistoricalFollowUp,
        })
      : [];
    if (commitIncidents.length > 0) {
      rememberPreviewSyncIncidents(commitIncidents);
    }
    const recordedIncidents = [...commitIncidents, ...resolvedIncidents];
    if (recordedIncidents.length > 0) {
      void recordSyncIncidents(recordedIncidents).catch(() => undefined);
    }
    // The structural CAS already committed. Even if its UI execution was superseded (same session)
    // while the write was in flight, enqueue the handoff; the clinical queue revalidates run authority
    // before any patch and discards an obsolete run without touching the newer census.
    await runClinicalStage(outcome.commit.clinicalHandoff);
  };

  const finishFailedPersistence = (error: unknown) => {
    if (!isCurrent()) return;
    if (isRayenStructuralPlanChangedError(error)) {
      const preparedContext = registry.prepared.current;
      if (preparedContext?.runId === runId) {
        registry.prepared.current = { ...preparedContext, record: error.freshRecord };
      }
      transition(
        error.replannedDiff.conflicts.length > 0
          ? { type: 'needs_review', scope: 'structure' }
          : { type: 'awaiting_review' }
      );
      const replan = registry.replan.current;
      if (matchesRayenStructuralReplan(replan, identity)) {
        registry.replan.current = startRayenStructuralReviewTiming(replan, monotonicNow);
      }
      if (error.replannedDiff.conflicts.length > 0) {
        const replannedIncidents = buildSyncIncidentsFromDiff({
          runId,
          record: error.freshRecord,
          diff: error.replannedDiff,
          outcome: 'blocked',
        });
        rememberPreviewSyncIncidents(replannedIncidents);
        void recordSyncIncidents(replannedIncidents).catch(() => undefined);
      }
      setState(previous => ({
        ...previous,
        diff: error.replannedDiff,
        isPreviewOpen: true,
        result: null,
        hasSkippedItems: false,
        error: error.message,
      }));
      return;
    }
    transition({ type: 'failed' });
    // The classified cause is what separates «the session lost permission» from «the server
    // refused» in the history; a committed structure keeps its error out of the apply evidence.
    void failRun(
      classifyRayenApplyFailureReason(error),
      runId,
      structureCommitted ? undefined : error
    ).catch(() => undefined);
    if (!structureCommitted && plan?.base.date) {
      const failureIncident = buildSyncApplyFailureIncident({
        runId,
        censusDate: plan.base.date,
      });
      if (failureIncident) {
        void recordSyncIncidents([failureIncident]).catch(() => undefined);
      }
    }
    if (isDateVisible()) {
      setState(previous => ({
        ...previous,
        ...(afterReview ? { isPreviewOpen: true } : {}),
        error: getRayenImportErrorMessage(error),
      }));
    }
  };

  await runRayenStructuralPersistenceLifecycle({
    executionKey: rayenSyncExecutionKey(identity),
    activeExecutionKeys: registry.persisting,
    isCurrent,
    startPersistence: () => {
      plan = preparePlan();
      if (!plan) return false;
      transition({ type: 'persisting_structure' });
      setState(previous => ({
        ...previous,
        isPreviewOpen: false,
        hasSkippedItems: false,
        error: null,
      }));
      return true;
    },
    persist: () =>
      runSerializedPersistence(() => {
        const writePlan = plan;
        if (!isCurrent() || !writePlan) return Promise.resolve(null);
        return applyConfirmedRayenImport({
          ...writePlan,
          session,
          applyPreviousDays,
          dailyRecord,
          isAdmin,
          ensureRun,
          // The day's write turn may wait for another edit; the send re-checks this run's session.
          applyDiff: (record, diff, clinicalDay) => applyDiff(record, diff, clinicalDay, session),
          getFreshRecord: () => loadAuthoritativeStructuralRecord(writePlan.base.date),
          createId: () => crypto.randomUUID(),
          onRetry: () =>
            recordRunPerformance(
              { counters: { retries: 1 }, coordination: { structuralReplans: 1 } },
              runId
            ),
        });
      }),
    persistenceOptions: {
      applyPreviousDays,
      now: monotonicNow,
      onDuration: durationMs => {
        if (!isCurrent()) return;
        recordRunPerformance({ stagesMs: { structuralPersistence: durationMs } }, runId);
      },
    },
    continueAfterCommit,
    finishFailedPersistence,
  });
};
