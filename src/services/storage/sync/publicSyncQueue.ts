import { sessionEpochGuard } from '@/services/session/sessionStorageTransition';
import type { OperationalTelemetryOperation } from '@/shared/observability/operationalTelemetryOperations';
import type { CudyrArchiveOutboxPayload } from '@/types/domain/cudyrHistory';
import { ensureDbReady } from '@/services/storage/indexeddb/indexedDbCore';
import { runWithIndexedDbConnectionRecovery } from '@/services/storage/indexeddb/indexedDbCoreSupport';
import { extractOperationalErrorName } from '@/services/observability/operationalError';
import type { SyncTask } from '@/services/storage/syncQueueTypes';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { createBrowserSyncRuntime } from '@/services/storage/sync/browserSyncRuntime';
import { createDexieSyncQueueStore } from '@/services/storage/sync/dexieSyncQueueStore';
import { createFirestoreSyncTransport } from '@/services/storage/sync/firestoreSyncTransport';
import { createDailyRecordSyncQueueActions } from '@/services/storage/sync/publicDailyRecordSyncQueueActions';
import {
  createSyncQueueEngine,
  type ProcessSyncQueueOptions,
} from '@/services/storage/sync/syncQueueEngine';
import type {
  SyncQueueEnqueueResult,
  SyncQueueTelemetry,
} from '@/services/storage/sync/syncQueuePorts';
import type { SyncQueueEnqueueOptions } from '@/services/storage/sync/syncQueueEnqueuePolicy';
import {
  authoredOptions,
  guardAuthoringSession,
  type PublicWriteOptions,
} from '@/services/session/authoringSession';
import type { SyncQueueOperationSnapshot } from '@/services/storage/sync/syncQueueTaskFactory';
import { classifySyncError, ConcurrencyError } from '@/services/storage/syncErrorCatalog';
import { createDomainObservability } from '@/services/observability/domainObservability';
import { recordOperationalTelemetry } from '@/services/observability/operationalTelemetryRecorder';
import {
  BASE_RETRY_DELAY_MS,
  MAX_RETRIES,
  MAX_RETRY_DELAY_MS,
  SYNC_QUEUE_BATCH_SIZE,
  SYNC_QUEUE_MAX_PENDING_TASKS,
} from '@/services/storage/sync/syncQueueOperationalBudgets';
import { recordSyncQueueBudgetTelemetry } from '@/services/storage/sync/syncQueueTelemetryController';

const syncObservability = createDomainObservability('sync', 'SyncQueue');
const syncQueueStore = createDexieSyncQueueStore();
const syncRuntime = createBrowserSyncRuntime();
const getSyncOwnerKey = (): string | null => syncRuntime.getOwnerKey();

class SyncSessionChangedError extends Error {
  constructor() {
    super('La sesión cambió durante la lectura de pendientes.');
    this.name = 'SyncSessionChangedError';
  }
}

// An intervening logout invalidates the read even if the same owner and generation return.
const captureReadSession = () => {
  const sameSession = sessionEpochGuard();
  const ownerKey = getSyncOwnerKey();
  const generation = syncRuntime.getSessionGeneration?.();
  const isCurrent = () =>
    sameSession() &&
    ownerKey === getSyncOwnerKey() &&
    generation === syncRuntime.getSessionGeneration?.();
  const assertCurrent = () => {
    if (!isCurrent()) throw new SyncSessionChangedError();
  };
  return {
    ownerKey,
    assertCurrent,
    async read<T>(query: () => Promise<T>): Promise<T> {
      const result = await runWithIndexedDbConnectionRecovery(
        () => {
          assertCurrent();
          return query();
        },
        { ensureReady: ensureDbReady, canRetry: isCurrent }
      );
      assertCurrent();
      return result;
    },
  };
};

const toSyncIssueMessage = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message.trim().length > 0 ? error.message : fallback;

const withErrorName = (
  error: unknown,
  context: Record<string, unknown> = {}
): Record<string, unknown> => {
  const errorName = extractOperationalErrorName(error);
  return errorName ? { ...context, errorName } : context;
};

const recordSyncRuntimeReadFailure = (
  operation: OperationalTelemetryOperation,
  error: unknown,
  context: Record<string, unknown> = {}
): void => {
  if (error instanceof SyncSessionChangedError) return;
  recordOperationalTelemetry({
    category: 'sync',
    operation,
    status: 'failed',
    runtimeState: 'blocked',
    issues: [toSyncIssueMessage(error, 'La cola de sincronizacion no pudo leerse.')],
    context: withErrorName(error, context),
  });
};

const buildUnavailableSyncQueueTelemetry = (error: unknown): SyncQueueTelemetry => ({
  pending: 0,
  failed: 0,
  conflict: 0,
  retrying: 0,
  orphanedTasks: 0,
  oldestPendingAgeMs: 0,
  oldestDirectQueueAgeMs: 0,
  batchSize: SYNC_QUEUE_BATCH_SIZE,
  pendingBudgetState: 'ok',
  oldestPendingBudgetState: 'ok',
  directQueueBudgetState: 'ok',
  retryingBudgetState: 'ok',
  runtimeState: 'blocked',
  readState: 'unavailable',
  ownerKey: getSyncOwnerKey(),
  issues: [toSyncIssueMessage(error, 'La cola de sincronizacion no pudo leerse.')],
});

const syncQueueEngine = createSyncQueueEngine({
  store: syncQueueStore,
  runtime: syncRuntime,
  transport: createFirestoreSyncTransport(),
  batchSize: SYNC_QUEUE_BATCH_SIZE,
  maxPendingTasks: SYNC_QUEUE_MAX_PENDING_TASKS,
  maxRetries: MAX_RETRIES,
  baseRetryDelayMs: BASE_RETRY_DELAY_MS,
  maxRetryDelayMs: MAX_RETRY_DELAY_MS,
});

export const {
  completeDirectDailyRecordSyncTask,
  ackDailyRecordSyncTask,
  replacePendingDailyRecordSyncTaskWithLocalRecord,
  adoptAuthoritativeDailyRecordAtomically,
  releaseDailyRecordPreOutboxHold,
  renewDailyRecordPreOutboxHold,
} = createDailyRecordSyncQueueActions({
  ensureReady: ensureDbReady,
  store: syncQueueStore,
  getOwnerKey: getSyncOwnerKey,
  logger: syncObservability.logger,
  replacePendingTask: syncQueueEngine.replacePendingDailyRecordTaskWithLocalRecord,
  triggerProcessing: syncQueueEngine.triggerProcessing,
});

export const isConflictSyncError = (error: unknown): boolean =>
  classifySyncError(error).category === 'conflict';
export const isRetryableSyncError = (error: unknown): boolean => classifySyncError(error).retryable;

export const getSyncQueueAlertCounts = async (): Promise<{
  failed: number;
  conflict: number;
}> => {
  try {
    return await captureReadSession().read(() => syncQueueEngine.getAlertCounts());
  } catch (error) {
    if (!(error instanceof SyncSessionChangedError)) {
      syncObservability.logger.warn('Failed to read queue alert counts', error);
      recordSyncRuntimeReadFailure('sync_queue_stats_unavailable', error, {
        source: 'public_sync_queue',
        scope: 'alert_counts',
      });
      // An unavailable count must not clear a previously visible conflict.
      throw error;
    }
    return { failed: 0, conflict: 0 };
  }
};

export const getSyncQueueTelemetry = async (): Promise<SyncQueueTelemetry> => {
  try {
    const session = captureReadSession();
    const telemetry = await session.read(() => syncQueueEngine.getTelemetry());
    const { ownerKey } = session;
    const { orphanedTasks } = telemetry;
    session.assertCurrent();
    recordSyncQueueBudgetTelemetry(telemetry, {
      source: 'public_sync_queue',
      batchSize: SYNC_QUEUE_BATCH_SIZE,
      maxRetries: MAX_RETRIES,
      ownerKey,
      orphanedTasks,
    });
    return {
      ...telemetry,
      ownerKey,
      orphanedTasks,
      readState: 'ok',
    };
  } catch (error) {
    if (!(error instanceof SyncSessionChangedError)) {
      syncObservability.logger.warn('Failed to read queue telemetry', error);
      recordSyncRuntimeReadFailure('sync_queue_telemetry_unavailable', error, {
        source: 'public_sync_queue',
        batchSize: SYNC_QUEUE_BATCH_SIZE,
        maxRetries: MAX_RETRIES,
      });
    }
    return buildUnavailableSyncQueueTelemetry(error);
  }
};

export const listRecentSyncQueueOperations = async (
  limit: number
): Promise<SyncQueueOperationSnapshot[]> => {
  try {
    return await captureReadSession().read(() => syncQueueEngine.listRecentOperations(limit));
  } catch (error) {
    if (!(error instanceof SyncSessionChangedError)) {
      syncObservability.logger.warn('Failed to list recent operations', error);
      recordSyncRuntimeReadFailure('sync_queue_recent_operations_unavailable', error, {
        source: 'public_sync_queue',
        limit,
      });
    }
    throw error;
  }
};

type TaskMeta = Pick<SyncTask, 'contexts' | 'origin' | 'recoveryPolicy' | 'syncContract'>;

const enqueue = async (
  type: SyncTask['type'],
  meta: TaskMeta | undefined,
  write: () => Promise<SyncQueueEnqueueResult>,
  localRecord?: DailyRecord
): Promise<SyncQueueEnqueueResult> => {
  const date = localRecord?.date;
  try {
    const result = await runWithIndexedDbConnectionRecovery(write, { ensureReady: ensureDbReady });
    if (!result.accepted && result.mode === 'rejected_backpressure') {
      recordOperationalTelemetry({
        category: 'sync',
        operation: 'sync_queue_backpressure_rejected',
        status: 'failed',
        runtimeState: 'blocked',
        date,
        issues: [
          'La cola de sincronizacion alcanzo su limite operativo y no acepto una nueva tarea.',
        ],
        context: {
          type,
          contexts: meta?.contexts,
          origin: meta?.origin,
          recoveryPolicy: meta?.recoveryPolicy,
          pendingTasks: result.pendingTasks,
          maxPendingTasks: result.maxPendingTasks,
        },
      });
    }
    return result;
  } catch (error) {
    // A stale local write is a conflict for the caller, not a storage failure.
    const transactional = !!localRecord;
    if (transactional && error instanceof ConcurrencyError) throw error;
    syncObservability.logger.error(
      transactional ? 'Failed to queue task with local record' : 'Failed to queue task',
      error
    );
    recordOperationalTelemetry({
      category: 'sync',
      operation: transactional
        ? 'sync_queue_transactional_enqueue_failure'
        : 'sync_queue_enqueue_failure',
      status: 'failed',
      runtimeState: 'blocked',
      date,
      issues: [
        toSyncIssueMessage(
          error,
          transactional
            ? 'La cola de sincronizacion no pudo guardar el registro y la tarea.'
            : 'La cola de sincronizacion no pudo recibir la tarea.'
        ),
      ],
      context: withErrorName(error, {
        type,
        ...(transactional && { date }),
        contexts: meta?.contexts,
        origin: meta?.origin,
        recoveryPolicy: meta?.recoveryPolicy,
      }),
    });
    return {
      accepted: false,
      mode: 'enqueue_failed',
      pendingTasks: 0,
      maxPendingTasks: SYNC_QUEUE_MAX_PENDING_TASKS,
    };
  }
};

export const queueSyncTask = async (
  type: SyncTask['type'],
  payload: unknown,
  meta?: TaskMeta,
  options: PublicWriteOptions<SyncQueueEnqueueOptions> = {}
): Promise<SyncQueueEnqueueResult> => {
  // Captured before the first wait: the task belongs to whoever asked, never to a later owner.
  const authored = authoredOptions(options);
  return enqueue(type, meta, () => syncQueueEngine.queueTask(type, payload, meta, authored));
};

/** The immutable CUDYR snapshot is the outbox payload: no separate local census write. */
export const queueCudyrArchiveTask = async (
  payload: CudyrArchiveOutboxPayload,
  options: SyncQueueEnqueueOptions
): Promise<SyncQueueEnqueueResult> =>
  runWithIndexedDbConnectionRecovery(
    () => syncQueueEngine.queueTask('ARCHIVE_CUDYR', payload, { contexts: ['clinical'] }, options),
    { ensureReady: ensureDbReady }
  );
export const queueDailyRecordSyncTaskWithLocalRecord = async (
  record: DailyRecord,
  meta: TaskMeta | undefined,
  options: SyncQueueEnqueueOptions
): Promise<SyncQueueEnqueueResult> => {
  const type = 'UPDATE_DAILY_RECORD';
  const result = await enqueue(
    type,
    meta,
    () => syncQueueEngine.queueDailyRecordTaskWithLocalRecord(record, meta, options),
    record
  );
  if (result.mode === 'retained_for_owner') {
    recordOperationalTelemetry({
      category: 'sync',
      operation: 'sync_queue_write_retained_for_owner',
      status: 'degraded',
      runtimeState: 'recoverable',
      date: record.date,
      issues: ['La sesión cambió antes de guardar; el cambio quedó para su usuario original.'],
      context: {
        type,
        date: record.date,
        ownerKey: options.authoringSession.ownerKey,
        contexts: meta?.contexts,
        origin: meta?.origin,
      },
    });
  }
  return result;
};

const runQuarantinedSyncTaskAction = async (
  operation: 'sync_queue_quarantine_retry' | 'sync_queue_quarantine_discard',
  taskId: number,
  action: (ownerKey: string | null) => Promise<boolean> | undefined
): Promise<boolean> => {
  const { session, isCurrent } = guardAuthoringSession();
  try {
    const applied = await runWithIndexedDbConnectionRecovery(
      async () => isCurrent() && (await action(session.ownerKey)) === true,
      { ensureReady: ensureDbReady, canRetry: isCurrent }
    );
    recordOperationalTelemetry({
      category: 'sync',
      operation,
      status: applied ? 'success' : 'degraded',
      runtimeState: applied ? undefined : 'recoverable',
      issues: applied ? [] : ['La tarea no admite esta acción o ya no está disponible.'],
      context: { taskId },
    });
    return applied;
  } catch (error) {
    syncObservability.logger.warn('Failed to run quarantined task action', error);
    recordSyncRuntimeReadFailure(`${operation}_failure`, error, { taskId });
    return false;
  }
};

export const retryQuarantinedSyncTask = async (taskId: number): Promise<boolean> => {
  const applied = await runQuarantinedSyncTaskAction(
    'sync_queue_quarantine_retry',
    taskId,
    ownerKey => syncQueueStore.requeueQuarantinedTask?.(taskId, ownerKey)
  );
  if (applied) syncQueueEngine.triggerProcessing();
  return applied;
};

export const discardQuarantinedSyncTask = (taskId: number): Promise<boolean> =>
  runQuarantinedSyncTaskAction('sync_queue_quarantine_discard', taskId, ownerKey =>
    syncQueueStore.discardQuarantinedTask?.(taskId, ownerKey)
  );

export const processSyncQueue = async (options?: ProcessSyncQueueOptions): Promise<void> => {
  try {
    await runWithIndexedDbConnectionRecovery(() => syncQueueEngine.processQueue(options), {
      ensureReady: ensureDbReady,
    });
  } catch (error) {
    syncObservability.logger.error('Failed to process queue', error);
    recordOperationalTelemetry({
      category: 'sync',
      operation: 'sync_queue_process_failure',
      status: 'failed',
      runtimeState: 'blocked',
      issues: [toSyncIssueMessage(error, 'La cola de sincronizacion no pudo procesarse.')],
      context: withErrorName(error, {
        source: 'public_sync_queue',
      }),
    });
  }
};

export const ensureSyncQueueOnlineListener = (): void => {
  syncQueueEngine.ensureOnlineListener();
};

ensureSyncQueueOnlineListener();

export type { SyncQueueEnqueueResult, SyncQueueOperationSnapshot, SyncQueueTelemetry };
