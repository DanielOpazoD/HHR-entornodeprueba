import { rayenCheckpointOptions } from '../workflow/rayenCensusPersistenceGuard';
import {
  guardAuthoringSession,
  type AuthoringSession,
  type AuthoringSessionGuard,
} from '@/services/session/authoringSession';
import { useCallback, useRef, type MutableRefObject } from 'react';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type {
  RayenSyncEvent,
  RayenCaptureFailureCheck,
  RayenSyncFailureReason,
  RayenSyncPerformanceDelta,
  RayenSyncPolicy,
  RayenSyncReviewRequirement,
  RayenSyncSource,
  RayenSyncStructuralReviewEvidence,
} from '@/types/domain/rayenSync';
import type { CensusImportDiff } from '../contracts/censusImportDiff';
import type { ClinicalFillSummary } from '../clinicalFillRunner';
import type { NursingStaffingProposal } from '../contracts/nursingShiftInference';
import type { RayenExtensionHealthState } from './useRayenExtensionHealth';
import {
  buildAppliedRayenSyncEvent,
  buildFailedRayenSyncEvent,
  buildRayenSyncCoverage,
  countRayenSyncIssueCauses,
  buildRayenStaffingObservation,
  completeRayenSyncEvent,
  rayenSyncMetaFromEvent,
  upsertRayenSyncEvent,
  type RayenSyncRun,
} from '../workflow/rayenSyncHistory';
import { mergeRayenSyncPerformance } from '../domain/rayenSyncPerformance';
import {
  isDailyRecordWriteRejectedResult,
  toDailyRecordWriteError,
} from '@/services/repositories/contracts/dailyRecordResults';
import { createRayenSyncRunLifecycle } from '../domain/rayenSyncRunLifecycle';
import { buildRayenApplyFailureEvidence } from '../domain/rayenApplyFailureEvidence';
import {
  type RayenSyncOperationalErrorKind,
  classifyRayenApplyFailureReason,
  classifyRayenSyncError,
  reportRayenSyncTerminal,
  reportRayenSyncWarning,
} from '../observability/rayenSyncDiagnostics';

interface UseRayenSyncAuditInput {
  currentRecordRef: MutableRefObject<DailyRecord | null | undefined>;
  patchDailyRecord: (input: {
    date?: string;
    partial: DailyRecordPatch;
    options: ReturnType<typeof rayenCheckpointOptions> & { authoringSession: AuthoringSession };
  }) => Promise<unknown>;
  loadDailyRecord?: (date: string) => Promise<DailyRecord>;
  actor: string;
  now?: () => Date;
  createId?: () => string;
}

const defaultNow = (): Date => new Date();
const defaultCreateId = (): string => crypto.randomUUID();
const MAX_METADATA_WRITE_RETRIES = 2;

interface CompleteRayenSyncRunOptions {
  checkSession?: () => void;
  /** Captured by the caller before any wait, such as the persistence queue. */
  session?: AuthoringSessionGuard;
  retry?: boolean;
  structuralReview?: RayenSyncStructuralReviewEvidence;
}

const isConcurrencyFailure = (error: unknown): boolean =>
  error instanceof Error &&
  (error.name === 'ConcurrencyError' ||
    /modificado por otro usuario|actualiz[oó] hace un momento/i.test(error.message));

const assertMetadataPatchAccepted = (payload: unknown): void => {
  const result = (
    payload as
      { result?: Parameters<typeof isDailyRecordWriteRejectedResult>[0] } | null | undefined
  )?.result;
  if (!result || !isDailyRecordWriteRejectedResult(result)) return;
  throw toDailyRecordWriteError(result, 'No se confirmó el guardado.');
};

const sourceFromHealth = (health?: RayenExtensionHealthState): RayenSyncSource | undefined =>
  health?.report
    ? {
        extensionVersion: health.report.version,
        protocolVersion: health.report.protocolVersion,
        fichaMedico: health.report.fichaMedico.status,
        gestionCamas: health.report.gestionCamas.status,
      }
    : undefined;

export const useRayenSyncAudit = ({
  currentRecordRef,
  patchDailyRecord,
  loadDailyRecord,
  actor,
  now = defaultNow,
  createId = defaultCreateId,
}: UseRayenSyncAuditInput) => {
  const lifecycleRef = useRef<ReturnType<typeof createRayenSyncRunLifecycle> | null>(null);
  lifecycleRef.current ??= createRayenSyncRunLifecycle();
  const lifecycle = lifecycleRef.current;

  const persistMetadataPatch = useCallback(
    async <T>(
      fallbackRecord: DailyRecord,
      build: (freshRecord: DailyRecord) => { patch: DailyRecordPatch | null; value: T },
      author: AuthoringSessionGuard
    ): Promise<T> => {
      const { check, session } = author;
      const targetDate = fallbackRecord.date;
      let base = fallbackRecord;
      let lastError: unknown;
      for (let attempt = 0; attempt <= MAX_METADATA_WRITE_RETRIES; attempt += 1) {
        check();
        const prepared = build(base);
        if (!prepared.patch) return prepared.value;
        try {
          assertMetadataPatchAccepted(
            await patchDailyRecord({
              date: targetDate,
              partial: prepared.patch,
              options: { ...rayenCheckpointOptions(base), authoringSession: session },
            })
          );
          check();
          return prepared.value;
        } catch (error) {
          check();
          lastError = error;
          if (
            !isConcurrencyFailure(error) ||
            !loadDailyRecord ||
            attempt === MAX_METADATA_WRITE_RETRIES
          ) {
            throw error;
          }
          const reloaded = await loadDailyRecord(targetDate);
          check();
          if (reloaded.date !== targetDate) {
            throw new Error('La lectura del censo corresponde a otra fecha.');
          }
          base = reloaded;
        }
      }
      throw lastError;
    },
    [loadDailyRecord, patchDailyRecord]
  );

  const recordRunPerformance = useCallback(
    (delta: RayenSyncPerformanceDelta, runId = lifecycle.getActiveRun()?.id): void => {
      if (!runId) return;
      const run = lifecycle.getRun(runId);
      if (run) run.performance = mergeRayenSyncPerformance(run.performance, delta);
    },
    [lifecycle]
  );

  const startRun = useCallback(
    (
      health?: RayenExtensionHealthState,
      performance?: RayenSyncPerformanceDelta,
      policy?: RayenSyncPolicy,
      reviewRequirement?: RayenSyncReviewRequirement
    ): RayenSyncRun => {
      const run: RayenSyncRun = {
        id: createId(),
        sourceDate: currentRecordRef.current?.date ?? '',
        startedAt: now().toISOString(),
        by: actor,
        source: sourceFromHealth(health),
        ...(health?.report?.buildId ? { extensionBuildId: health.report.buildId } : {}),
        policy,
        reviewRequirement,
        performance: mergeRayenSyncPerformance(undefined, performance),
      };
      const { superseded } = lifecycle.start(run);
      if (superseded) {
        reportRayenSyncTerminal(superseded, 'cancelled', {
          cancellationReason: 'superseded',
        });
      }
      return run;
    },
    [actor, createId, currentRecordRef, lifecycle, now]
  );

  const ensureRun = useCallback(
    (): RayenSyncRun => lifecycle.getActiveRun() ?? startRun(),
    [lifecycle, startRun]
  );

  const getRun = useCallback(
    (runId: string): RayenSyncRun | undefined => lifecycle.getRun(runId),
    [lifecycle]
  );

  const applyRunToRecord = useCallback(
    (record: DailyRecord, diff: CensusImportDiff) => {
      const run = ensureRun();
      const event = buildAppliedRayenSyncEvent(run, diff, now().toISOString());
      lifecycle.markApplied(run.id);
      const stamped: DailyRecord = {
        ...record,
        rayenSync: rayenSyncMetaFromEvent(event),
        rayenSyncHistory: upsertRayenSyncEvent(record.rayenSyncHistory, event),
      };
      return { run, event, record: stamped };
    },
    [ensureRun, lifecycle, now]
  );

  const completeRun = useCallback(
    async (
      recordAtApply: DailyRecord,
      summary: ClinicalFillSummary,
      staffingProposal?: NursingStaffingProposal | null,
      requestedRunId?: string,
      options?: CompleteRayenSyncRunOptions
    ): Promise<void> => {
      const session = options?.session ?? guardAuthoringSession();
      const check = () => {
        options?.checkSession?.();
        session.check();
      };
      check();
      // Use the applied run id even when a newer manual attempt has started.
      const runId = requestedRunId ?? recordAtApply.rayenSync?.runId;
      if (!runId) return;
      const claim = lifecycle.claimTerminal(runId);
      // A clinical-only retry may update the same persisted terminal event in this session.
      // Ordinary duplicate callbacks remain inert.
      if (!claim && !options?.retry) return;
      const at = now().toISOString();
      const coverage = buildRayenSyncCoverage(summary.total, summary.errors, at, recordAtApply);
      if (summary.incremental) coverage.incremental = summary.incremental;
      // Without these a partial run reached production telemetry as `unclassified_issue` only.
      const issueEvidence = summary.errors.length
        ? {
            issueCount: summary.errors.length,
            patientCount: coverage.errors,
          }
        : {};
      const liveRecord = currentRecordRef.current;
      const fallback =
        liveRecord?.date === recordAtApply.date &&
        liveRecord.rayenSyncHistory?.some(event => event.id === runId)
          ? liveRecord
          : recordAtApply;
      const staffing = buildRayenStaffingObservation(staffingProposal);
      const persistTerminal = async (
        failureReason?: RayenSyncFailureReason,
        errorKind?: RayenSyncOperationalErrorKind
      ) => {
        const saved = await persistMetadataPatch(
          fallback,
          base => {
            check();
            const applied = base.rayenSyncHistory?.find(event => event.id === runId);
            if (!applied) return { patch: null, value: null };
            const completed = completeRayenSyncEvent(
              applied,
              coverage,
              staffing,
              mergeRayenSyncPerformance(
                claim?.run?.performance ?? applied.performance,
                summary.performance
              ),
              options?.structuralReview ?? applied.structuralReview
            );
            const event: RayenSyncEvent = failureReason
              ? { ...completed, status: 'failed', failureReason }
              : completed;
            const patch: DailyRecordPatch = {
              rayenSyncHistory: upsertRayenSyncEvent(base.rayenSyncHistory, event),
            };
            if (base.rayenSync?.runId === runId) patch.rayenSync = rayenSyncMetaFromEvent(event);
            return { patch, value: event };
          },
          session
        );
        check();
        if (!saved) {
          if (claim) lifecycle.releaseTerminal(claim);
          reportRayenSyncWarning('sync_audit_event_missing', { runId });
          return;
        }
        if (claim) lifecycle.commitTerminal(claim);
        if (failureReason) {
          reportRayenSyncTerminal(
            claim?.run ?? saved,
            'failed',
            {
              failureReason,
              errorKind,
              ...issueEvidence,
              ...(summary.errors.length && {
                issueCauses: countRayenSyncIssueCauses(summary.errors),
              }),
            },
            saved.completedAt
          );
        } else if (claim) {
          reportRayenSyncTerminal(
            claim.run ?? saved,
            saved.status === 'partial' ? 'partial' : 'complete',
            {
              ...issueEvidence,
              issueCauses: countRayenSyncIssueCauses(
                summary.errors,
                saved.structuralReview?.issues
              ),
            },
            saved.completedAt
          );
        }
      };
      try {
        await persistTerminal();
      } catch (error) {
        if (!session.isCurrent()) {
          if (claim) lifecycle.releaseTerminal(claim);
          check();
        }
        const errorKind = classifyRayenSyncError(error);
        reportRayenSyncWarning('sync_audit_persist_failed', { runId, errorKind });
        try {
          await persistTerminal(classifyRayenApplyFailureReason(error), errorKind);
        } catch (recoveryError) {
          if (claim) lifecycle.releaseTerminal(claim);
          check();
          reportRayenSyncWarning('sync_audit_terminal_recovery_failed', {
            runId,
            errorKind: classifyRayenSyncError(recoveryError),
          });
        }
        throw error;
      }
    },
    [currentRecordRef, lifecycle, now, persistMetadataPatch]
  );

  const failRun = useCallback(
    async (
      reason: RayenSyncFailureReason,
      runId?: string,
      error?: unknown,
      captureCheck?: RayenCaptureFailureCheck,
      // The caller captures it before any wait, such as the persistence queue.
      session: AuthoringSessionGuard = guardAuthoringSession()
    ): Promise<void> => {
      // Whoever holds the tab now neither files nor closes the run of the person before.
      if (!session.isCurrent()) return;
      const id = runId ?? lifecycle.getActiveRun()?.id;
      const run = id ? lifecycle.getRun(id) : undefined;
      const record = currentRecordRef.current;
      if (!run) return;
      const claim = lifecycle.claimTerminal(run.id);
      if (!claim) return;
      const event = buildFailedRayenSyncEvent(run, reason, now().toISOString());
      const evidence = buildRayenApplyFailureEvidence(error, run.sourceDate);
      if (evidence) event.structuralReview = evidence;
      const matchingRecord =
        record && (!run.sourceDate || record.date === run.sourceDate) ? record : null;
      if (matchingRecord || (run.sourceDate && loadDailyRecord)) {
        try {
          let targetRecord = matchingRecord;
          if (!targetRecord && run.sourceDate && loadDailyRecord) {
            const loaded = await loadDailyRecord(run.sourceDate);
            session.check();
            if (loaded.date === run.sourceDate) targetRecord = loaded;
          }
          if (targetRecord) {
            await persistMetadataPatch(
              targetRecord,
              base => ({
                patch: {
                  rayenSyncHistory: upsertRayenSyncEvent(base.rayenSyncHistory, event),
                },
                value: undefined,
              }),
              session
            );
          }
        } catch (persistError) {
          reportRayenSyncWarning('sync_audit_persist_failed', {
            runId: run.id,
            errorKind: classifyRayenSyncError(persistError),
          });
        }
      }
      lifecycle.commitTerminal(claim);
      reportRayenSyncTerminal(
        run,
        'failed',
        {
          failureReason: reason,
          ...(error !== undefined ? { errorKind: classifyRayenSyncError(error) } : {}),
          ...(captureCheck ? { captureCheck } : {}),
        },
        event.completedAt
      );
    },
    [currentRecordRef, lifecycle, loadDailyRecord, now, persistMetadataPatch]
  );

  const cancelRun = useCallback(() => {
    const cancellation = lifecycle.cancelActive();
    if (cancellation?.disposition === 'cancelled') {
      reportRayenSyncTerminal(cancellation.run, 'cancelled', {
        cancellationReason: 'operator',
      });
    }
  }, [lifecycle]);
  return {
    startRun,
    ensureRun,
    getRun,
    recordRunPerformance,
    applyRunToRecord,
    completeRun,
    failRun,
    cancelRun,
  };
};
