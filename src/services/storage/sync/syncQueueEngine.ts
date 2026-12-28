import { isAuthoringSessionCurrent } from '@/services/session/authoringSession';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { logError } from '@/services/utils/errorService';
import type { SyncTask } from '@/services/storage/syncQueueTypes';
import type {
  CreateSyncQueueEngineOptions,
  PendingDailyRecordSyncTaskIdentity,
  SyncQueueEnqueueResult,
  SyncQueueTelemetry,
  SyncTransportResult,
} from '@/services/storage/sync/syncQueuePorts';
import { measureRepositoryOperation } from '@/services/repositories/repositoryPerformance';
import {
  buildSyncQueueFailureContext,
  buildSyncQueueTaskContextMeta,
  resolveHeldConflictState,
  resolveSyncQueueFailureDecision,
} from '@/services/storage/sync/syncQueueFailurePolicy';
import {
  buildSyncQueueTelemetryFromRows,
  recordSyncQueueConflictTelemetry,
  recordSyncQueueDecisionTelemetry,
  recordSyncQueueStaleClaimTelemetry,
} from '@/services/storage/sync/syncQueueTelemetryController';
import { buildSyncTaskContract } from '@/services/storage/sync/syncTaskContractPolicy';
import {
  clearSyncTaskRuntimeState,
  buildTaskClaim,
  createSyncQueueAttemptId,
  createSyncQueueWorkerId,
  getSyncTaskKey,
  toSyncQueueOperationSnapshot,
  type SyncQueueOperationSnapshot,
} from '@/services/storage/sync/syncQueueTaskFactory';
import {
  resolvePreOutboxHoldState,
  resolveSyncTaskNextAttemptAt,
  type SyncQueueEnqueueOptions,
} from '@/services/storage/sync/syncQueueEnqueuePolicy';
import { replacePendingDailyRecordTask } from '@/services/storage/sync/syncQueuePendingDailyRecordReplacement';
import { hasPendingNursingHandoff } from './nursingHandoffTasks';
import { canReleaseClosedWindowRefusals } from '@/shared/access/censusDayWriteAccessPolicy';

export interface ProcessSyncQueueOptions {
  nursingHandoffOnly?: boolean;
  signal?: AbortSignal;
}

const SYNC_QUEUE_LEASE_MS = 30_000;
const SYNC_QUEUE_LEASE_HEARTBEAT_MS = 10_000;

// Promise.race also observes a late rejection if the sender is still finishing at logout.
const waitForSend = async (sending: Promise<SyncTransportResult | void>, signal: AbortSignal) => {
  let cancel!: () => void;
  const aborted = new Promise<void>(resolve => {
    cancel = resolve;
  });
  if (signal.aborted) cancel();
  else signal.addEventListener('abort', cancel, { once: true });
  try {
    return await Promise.race([sending, aborted]);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
};

export const createSyncQueueEngine = ({
  store,
  runtime,
  transport,
  batchSize,
  maxPendingTasks,
  maxRetries,
  baseRetryDelayMs,
  maxRetryDelayMs,
}: CreateSyncQueueEngineOptions) => {
  let isProcessing = false;
  let pendingWakeup = false;
  const workerId = createSyncQueueWorkerId();

  const triggerProcessing = (): void => {
    if (!runtime.isOnline()) return;
    if (isProcessing) {
      pendingWakeup = true;
      return;
    }
    void processQueue().catch(error => {
      logError(
        'Background sync queue processing failed',
        error instanceof Error ? error : undefined
      );
    });
  };

  const updateClaimedTaskState = async (
    task: SyncTask,
    patch: Partial<SyncTask> & { status: SyncTask['status'] }
  ): Promise<boolean> => {
    const claim = buildTaskClaim(task);
    if (!task.id || !claim) return false;
    const updated = await store.updateClaimed(
      task.id,
      {
        ...patch,
        leaseOwner: undefined,
        leaseUntil: undefined,
        attemptId: undefined,
        processingStartedAt: undefined,
      },
      claim
    );
    if (!updated) recordSyncQueueStaleClaimTelemetry(task, 'update');
    return updated;
  };

  const handleTaskFailure = async (task: SyncTask, error: unknown): Promise<void> => {
    const { shouldLogPermanentFailure, ...decision } = resolveSyncQueueFailureDecision({
      task,
      error,
      maxRetries,
      baseRetryDelayMs,
      maxRetryDelayMs,
    });

    if (!(await updateClaimedTaskState(task, { nextAttemptAt: undefined, ...decision }))) return;
    if (shouldLogPermanentFailure) {
      logError('Sync task permanently failed', error instanceof Error ? error : undefined, {
        ...buildSyncQueueFailureContext(task),
        taskId: task.id,
        type: task.type,
        key: task.key,
        retryCount: decision.retryCount,
        contexts: decision.contexts,
        recoveryPolicy: decision.recoveryPolicy,
      });
    }

    recordSyncQueueDecisionTelemetry(
      task,
      decision.error,
      decision.status === 'CONFLICT'
        ? 'conflict'
        : decision.status === 'FAILED'
          ? 'failed'
          : 'degraded',
      decision.status === 'CONFLICT' ? undefined : { retryCount: decision.retryCount }
    );
  };

  const queueTask = async (
    type: SyncTask['type'],
    payload: unknown,
    meta: Pick<SyncTask, 'contexts' | 'origin' | 'recoveryPolicy' | 'syncContract'> | undefined,
    options: SyncQueueEnqueueOptions
  ): Promise<SyncQueueEnqueueResult> => {
    const { enqueueStandaloneSyncTask } = await import('./enqueueStandaloneSyncTask');
    return enqueueStandaloneSyncTask(
      { store, runtime, maxPendingTasks, triggerProcessing },
      type,
      payload,
      meta,
      options
    );
  };

  const queueDailyRecordTaskWithLocalRecord = async (
    record: DailyRecord,
    meta: Pick<SyncTask, 'contexts' | 'origin' | 'recoveryPolicy' | 'syncContract'> | undefined,
    options: SyncQueueEnqueueOptions
  ): Promise<SyncQueueEnqueueResult> => {
    const type: SyncTask['type'] = 'UPDATE_DAILY_RECORD';
    const payload = record;
    const key = getSyncTaskKey(type, payload);
    const ownerKey = options.authoringSession.ownerKey;
    const taskOwnerKey = ownerKey ?? undefined;
    const now = Date.now();
    const contextMeta = buildSyncQueueTaskContextMeta({
      contexts: meta?.contexts,
      recoveryPolicy: meta?.recoveryPolicy,
    });
    const heldConflict =
      options.heldByConflict === undefined
        ? undefined
        : resolveHeldConflictState(options.heldByConflict, contextMeta.contexts, now);
    const existing = key
      ? await store.findReusableTask(type, key, ownerKey, options.authoringSession)
      : null;
    // The store merges this write's own intent with the pending task inside its transaction.
    const syncContract = buildSyncTaskContract(type, payload, meta?.syncContract);

    const pendingTasks = await store.countActive(ownerKey);
    // Only a write folding into an active task leaves the count unchanged: a blocked one revives,
    // and one without its copy is released in the store's transaction and a new task is created.
    if (
      isAuthoringSessionCurrent(options.authoringSession) &&
      existing?.status !== 'PENDING' &&
      pendingTasks >= maxPendingTasks
    ) {
      return {
        accepted: false,
        mode: 'rejected_backpressure',
        pendingTasks,
        maxPendingTasks,
      };
    }

    const mode = await store.saveDailyRecordWithTask(
      record,
      {
        opId: `${type}:${key ?? 'global'}:${now}`,
        type,
        payload,
        timestamp: now,
        retryCount: 0,
        key,
        ownerKey: taskOwnerKey,
        writerRole: options.authoringSession.writerRole,
        contexts: contextMeta.contexts,
        origin: meta?.origin || existing?.origin || 'direct_queue',
        recoveryPolicy: contextMeta.recoveryPolicy,
        syncContract,
        ...clearSyncTaskRuntimeState(),
        nextAttemptAt: resolveSyncTaskNextAttemptAt(now, options),
        ...resolvePreOutboxHoldState(now, options),
        ...heldConflict,
      },
      options.patchWrite,
      options.wholeRecordBase,
      options.authoringSession
    );
    // Kept for its author, off this session's day: nothing for this session to accept or send.
    if (mode === 'retained_for_owner')
      return { accepted: false, mode, pendingTasks, maxPendingTasks };
    if (heldConflict)
      recordSyncQueueConflictTelemetry(
        { type, key, contexts: contextMeta.contexts, origin: meta?.origin },
        heldConflict.error
      );

    if (!options.deferProcessing) {
      triggerProcessing();
    }
    return {
      accepted: true,
      mode,
      pendingTasks: mode === 'created' ? pendingTasks + 1 : pendingTasks,
      maxPendingTasks,
    };
  };
  const replacePendingDailyRecordTaskWithLocalRecord = async (
    record: DailyRecord,
    meta?: Pick<SyncTask, 'contexts' | 'origin' | 'recoveryPolicy' | 'syncContract'>,
    expectedTask?: PendingDailyRecordSyncTaskIdentity
  ): Promise<boolean> =>
    replacePendingDailyRecordTask({
      record,
      meta,
      store,
      runtime,
      triggerProcessing,
      expectedTask,
    });
  const getTelemetry = async (): Promise<SyncQueueTelemetry & { orphanedTasks: number }> => {
    const ownerKey = runtime.getOwnerKey();
    const { rows, foreignCount, ...stopped } = await store.readTelemetryInputs(ownerKey);
    return {
      ...buildSyncQueueTelemetryFromRows(rows, Date.now(), batchSize, stopped),
      orphanedTasks: foreignCount,
    };
  };
  const getAlertCounts = async (): Promise<{ failed: number; conflict: number }> => {
    const ownerKey = runtime.getOwnerKey();
    if (store.countAlertTasks) {
      return store.countAlertTasks(ownerKey);
    }
    const { failed, conflict } = await getTelemetry();
    return { failed, conflict };
  };

  const listRecentOperations = async (limit: number): Promise<SyncQueueOperationSnapshot[]> => {
    const rows = await store.listRecent(limit, runtime.getOwnerKey());
    return rows.map(toSyncQueueOperationSnapshot);
  };

  const isFenced = () => runtime.isFenced?.();

  /**
   * SAVE-04: a census day this person may no longer edit shows the server's version. Only a role
   * with a nurse window has one to close. The store checks the original writer, and this pass
   * checks that the same admitted account still acts as a nurse. For legacy sends without an
   * original role the current session keeps its existing recovery.
   */
  const releaseClosedWindowRefusals = async (owner: string | null, stopped: () => boolean) => {
    if (!owner || !store.releaseClosedWindowRefusals || stopped()) return;
    const sameSession = () =>
      !stopped() &&
      owner === runtime.getOwnerKey() &&
      owner === runtime.getAdmittedOwnerKey?.() &&
      owner === runtime.getActorKey?.();
    try {
      await store.releaseClosedWindowRefusals(
        owner,
        Date.now(),
        async () =>
          sameSession() &&
          canReleaseClosedWindowRefusals(await runtime.getWriterRole?.()) &&
          sameSession()
      );
    } catch (error) {
      // The tasks stay as they were; the next pass tries again.
      logError('Closed-window release failed', error instanceof Error ? error : undefined);
    }
  };

  const processQueue = async (options: ProcessSyncQueueOptions = {}): Promise<void> => {
    if (isProcessing || isFenced()) return;
    // Explicit drains may probe connectivity. Automatic passes only start online.
    const startedOnline = runtime.isOnline();
    const lostConnection = () => startedOnline && !runtime.isOnline();
    isProcessing = true;
    const owner = runtime.getOwnerKey();
    const generation = runtime.getSessionGeneration?.();
    const stopped = () =>
      isFenced() ||
      options.signal?.aborted ||
      owner !== runtime.getOwnerKey() ||
      generation !== runtime.getSessionGeneration?.();

    try {
      await measureRepositoryOperation(
        'syncQueue.process',
        async () => {
          while (true) {
            if (stopped() || lostConnection()) return;
            pendingWakeup = false;
            const now = Date.now();
            const readyTasks = await store.claimReadyPending(
              now,
              batchSize,
              runtime.getOwnerKey(),
              {
                leaseOwner: workerId,
                leaseUntil: now + SYNC_QUEUE_LEASE_MS,
                attemptId: createSyncQueueAttemptId(),
              },
              // Claiming is an exit: asked per task inside the claim's transaction, so a task is
              // taken only while this tab still acts for the owner this pass began with.
              (task: SyncTask) =>
                !stopped() &&
                !lostConnection() &&
                (!options.nursingHandoffOnly ||
                  (task.ownerKey === owner && hasPendingNursingHandoff(task)))
            );
            if (readyTasks.length === 0) {
              return;
            }

            // Only release work that never reached the transport. Each update checks the
            // original lease, so a task reclaimed by another tab remains untouched.
            const pauseOffline = async (index: number) => {
              await Promise.all(
                readyTasks
                  .slice(index)
                  .map(unsent => updateClaimedTaskState(unsent, { status: 'PENDING' }))
              );
            };
            for (const [index, task] of readyTasks.entries()) {
              if (stopped()) return;
              if (lostConnection()) return pauseOffline(index);
              if (!task.id) continue;

              try {
                const dispatchClaim = buildTaskClaim(task);
                if (!dispatchClaim) continue;
                const leaseUntil = Date.now() + SYNC_QUEUE_LEASE_MS;
                // A slow preceding task can outlive the batch lease. Fence and renew
                // atomically before dispatch, so another worker's task is never replayed. The
                // task replays as stored now: an earlier task of this batch may have changed it
                // (a refused note gives its values back to the day writes folded over it).
                const stored = store.renewClaim
                  ? await store.renewClaim(task.id, leaseUntil, dispatchClaim)
                  : (await store.updateClaimed(task.id, { leaseUntil }, dispatchClaim))
                    ? task
                    : null;
                if (!stored) {
                  recordSyncQueueStaleClaimTelemetry(task, 'update');
                  continue;
                }
                // Checked here, after the last wait: the very next step is the send.
                if (stopped()) return;
                if (lostConnection()) return pauseOffline(index);
                let activeLeaseUntil = leaseUntil;
                Object.assign(task, stored, { leaseUntil: activeLeaseUntil });
                const actorChanged = () =>
                  hasPendingNursingHandoff(task) &&
                  runtime.getActorKey &&
                  runtime.getActorKey() !== owner;
                const assertCanPublish = () => {
                  if (stopped() || actorChanged()) throw new Error('La sesión del envío cambió.');
                };
                assertCanPublish();
                let renewingLease = false;
                let transportSettled = false;
                let leaseHeartbeatInFlight: Promise<void> | null = null;
                const leaseHeartbeat = store.renewClaim
                  ? setInterval(() => {
                      if (renewingLease || transportSettled || stopped()) return;
                      renewingLease = true;
                      const nextLeaseUntil = Date.now() + SYNC_QUEUE_LEASE_MS;
                      const renewal = store
                        .renewClaim?.(task.id!, nextLeaseUntil, {
                          ...dispatchClaim,
                          leaseUntil: activeLeaseUntil,
                        })
                        .then(renewed => {
                          if (!renewed) return;
                          activeLeaseUntil = nextLeaseUntil;
                          task.leaseUntil = nextLeaseUntil;
                        })
                        .catch(() => {})
                        .finally(() => {
                          renewingLease = false;
                          if (leaseHeartbeatInFlight === renewal) {
                            leaseHeartbeatInFlight = null;
                          }
                        });
                      leaseHeartbeatInFlight = renewal ?? null;
                    }, SYNC_QUEUE_LEASE_HEARTBEAT_MS)
                  : null;
                let result: SyncTransportResult | void;
                try {
                  const sending = transport.run(task, assertCanPublish);
                  result = options.signal
                    ? await waitForSend(sending, options.signal)
                    : await sending;
                } finally {
                  transportSettled = true;
                  if (leaseHeartbeat !== null) clearInterval(leaseHeartbeat);
                  if (leaseHeartbeatInFlight) await leaseHeartbeatInFlight;
                }
                // Its ACK would write a day the failed logout cleared; the cleanup retry decides.
                if (stopped()) return;
                const deleted = await store.deleteClaimed(
                  task.id,
                  { ...dispatchClaim, leaseUntil: activeLeaseUntil },
                  result?.authoritativeRecord
                );
                if (!deleted) recordSyncQueueStaleClaimTelemetry(task, 'delete');
              } catch (error) {
                if (stopped()) return;
                await handleTaskFailure(task, error);
              }
            }

            if (pendingWakeup && options.nursingHandoffOnly) return;
            if (readyTasks.length < batchSize && !pendingWakeup) {
              return;
            }
          }
        },
        { thresholdMs: 250, context: `batch=${batchSize}` }
      );
      // Also after a pass with nothing to send: a clock corrected since a refusal releases it now.
      await releaseClosedWindowRefusals(owner, stopped);
    } finally {
      isProcessing = false;
      if (pendingWakeup) {
        pendingWakeup = false;
        if (!stopped() && runtime.isOnline()) {
          triggerProcessing();
        }
      }
    }
  };
  const ensureOnlineListener = (): void => runtime.onOnline(triggerProcessing);
  return {
    queueTask,
    queueDailyRecordTaskWithLocalRecord,
    replacePendingDailyRecordTaskWithLocalRecord,
    processQueue,
    getTelemetry,
    getAlertCounts,
    listRecentOperations,
    ensureOnlineListener,
    triggerProcessing,
  };
};
