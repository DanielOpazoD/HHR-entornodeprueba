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
import { authoredOptions, type PublicWriteOptions } from '@/services/session/authoringSession';
import type { SyncQueueOperationSnapshot } from '@/services/storage/sync/syncQueueTaskFactory';
import {
  buildSyncQueueDomainMetrics,
  type SyncQueueDomainMetrics,
} from '@/services/storage/sync/syncDomainPolicy';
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

const captureReadSession = (): { isCurrent: () => boolean; assertCurrent: () => void } => {
  const ownerKey = getSyncOwnerKey();
  const generation = syncRuntime.getSessionGeneration?.() ?? null;
  const isCurrent = () =>
    ownerKey === getSyncOwnerKey() && generation === (syncRuntime.getSessionGeneration?.() ?? null);
  return {
    isCurrent,
    assertCurrent: () => {
      if (!isCurrent()) {
        throw new SyncSessionChangedError();
      }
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
    const session = captureReadSession();
    return await runWithIndexedDbConnectionRecovery(
      async () => {
        const counts = await syncQueueEngine.getAlertCounts();
        session.assertCurrent();
        return counts;
      },
      { ensureReady: ensureDbReady, canRetry: session.isCurrent }
    );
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

export const getSyncQueueStats = async (): Promise<{
  pending: number;
  failed: number;
  conflict: number;
}> => {
  try {
    const session = captureReadSession();
    const { pending, failed, conflict } = await runWithIndexedDbConnectionRecovery(
      async () => {
        const stats = await syncQueueEngine.getTelemetry();
        session.assertCurrent();
        return stats;
      },
      { ensureReady: ensureDbReady, canRetry: session.isCurrent }
    );
    return { pending, failed, conflict };
  } catch (error) {
    if (!(error instanceof SyncSessionChangedError)) {
      syncObservability.logger.warn('Failed to read queue stats', error);
      recordSyncRuntimeReadFailure('sync_queue_stats_unavailable', error, {
        source: 'public_sync_queue',
      });
    }
    return { pending: 0, failed: 0, conflict: 0 };
  }
};

export const getSyncQueueTelemetry = async (): Promise<SyncQueueTelemetry> => {
  try {
    const session = captureReadSession();
    const telemetry = await runWithIndexedDbConnectionRecovery(
      async () => {
        const snapshot = await syncQueueEngine.getTelemetry();
        session.assertCurrent();
        return snapshot;
      },
      { ensureReady: ensureDbReady, canRetry: session.isCurrent }
    );
    const ownerKey = getSyncOwnerKey();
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
    const session = captureReadSession();
    return await runWithIndexedDbConnectionRecovery(
      async () => {
        const operations = await syncQueueEngine.listRecentOperations(limit);
        session.assertCurrent();
        return operations;
      },
      { ensureReady: ensureDbReady, canRetry: session.isCurrent }
    );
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

export const getSyncQueueDomainMetrics = async (): Promise<SyncQueueDomainMetrics> => {
  try {
    const session = captureReadSession();
    const tasks = await runWithIndexedDbConnectionRecovery(
      async () => {
        const all = await syncQueueStore.listAll(getSyncOwnerKey());
        session.assertCurrent();
        return all;
      },
      { ensureReady: ensureDbReady, canRetry: session.isCurrent }
    );
    return buildSyncQueueDomainMetrics(tasks);
  } catch (error) {
    if (!(error instanceof SyncSessionChangedError)) {
      syncObservability.logger.warn('Failed to read domain metrics', error);
      recordSyncRuntimeReadFailure('sync_queue_domain_metrics_unavailable', error, {
        source: 'public_sync_queue',
      });
    }
    return {
      byContext: {
        clinical: { pending: 0, failed: 0, conflict: 0, retrying: 0 },
        staffing: { pending: 0, failed: 0, conflict: 0, retrying: 0 },
        movements: { pending: 0, failed: 0, conflict: 0, retrying: 0 },
        handoff: { pending: 0, failed: 0, conflict: 0, retrying: 0 },
        metadata: { pending: 0, failed: 0, conflict: 0, retrying: 0 },
        unknown: { pending: 0, failed: 0, conflict: 0, retrying: 0 },
      },
      byOrigin: {},
      byRecoveryPolicy: {},
    };
  }
};

export const queueSyncTask = async (
  type: SyncTask['type'],
  payload: unknown,
  meta?: Pick<SyncTask, 'contexts' | 'origin' | 'recoveryPolicy' | 'syncContract'>,
  options: PublicWriteOptions<SyncQueueEnqueueOptions> = {}
): Promise<SyncQueueEnqueueResult> => {
  // Captured before the first wait: the task belongs to whoever asked, never to a later owner.
  const authored = authoredOptions(options);
  try {
    const result = await runWithIndexedDbConnectionRecovery(
      () => syncQueueEngine.queueTask(type, payload, meta, authored),
      { ensureReady: ensureDbReady }
    );
    if (!result.accepted && result.mode === 'rejected_backpressure') {
      recordOperationalTelemetry({
        category: 'sync',
        operation: 'sync_queue_backpressure_rejected',
        status: 'failed',
        runtimeState: 'blocked',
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
    syncObservability.logger.error('Failed to queue task', error);
    recordOperationalTelemetry({
      category: 'sync',
      operation: 'sync_queue_enqueue_failure',
      status: 'failed',
      runtimeState: 'blocked',
      issues: [toSyncIssueMessage(error, 'La cola de sincronizacion no pudo recibir la tarea.')],
      context: withErrorName(error, {
        type,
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
  meta: Pick<SyncTask, 'contexts' | 'origin' | 'recoveryPolicy' | 'syncContract'> | undefined,
  options: SyncQueueEnqueueOptions
): Promise<SyncQueueEnqueueResult> => {
  const type = 'UPDATE_DAILY_RECORD';
  try {
    const result = await runWithIndexedDbConnectionRecovery(
      () => syncQueueEngine.queueDailyRecordTaskWithLocalRecord(record, meta, options),
      { ensureReady: ensureDbReady }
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
    if (!result.accepted && result.mode === 'rejected_backpressure') {
      recordOperationalTelemetry({
        category: 'sync',
        operation: 'sync_queue_backpressure_rejected',
        status: 'failed',
        runtimeState: 'blocked',
        date: record.date,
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
    // A stale write the stored day refused is a conflict for the caller, not a storage failure.
    if (error instanceof ConcurrencyError) throw error;
    syncObservability.logger.error('Failed to queue task with local record', error);
    recordOperationalTelemetry({
      category: 'sync',
      operation: 'sync_queue_transactional_enqueue_failure',
      status: 'failed',
      runtimeState: 'blocked',
      date: record.date,
      issues: [
        toSyncIssueMessage(
          error,
          'La cola de sincronizacion no pudo guardar el registro y la tarea.'
        ),
      ],
      context: withErrorName(error, {
        type,
        date: record.date,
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

const runQuarantinedSyncTaskAction = async (
  operation: 'sync_queue_quarantine_retry' | 'sync_queue_quarantine_discard',
  taskId: number,
  action: () => Promise<boolean> | undefined
): Promise<boolean> => {
  try {
    const applied = await runWithIndexedDbConnectionRecovery(
      async () => (await action()) === true,
      { ensureReady: ensureDbReady }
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
  const applied = await runQuarantinedSyncTaskAction('sync_queue_quarantine_retry', taskId, () =>
    syncQueueStore.requeueQuarantinedTask?.(taskId, getSyncOwnerKey())
  );
  if (applied) syncQueueEngine.triggerProcessing();
  return applied;
};

export const discardQuarantinedSyncTask = (taskId: number): Promise<boolean> =>
  runQuarantinedSyncTaskAction('sync_queue_quarantine_discard', taskId, () =>
    syncQueueStore.discardQuarantinedTask?.(taskId, getSyncOwnerKey())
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

export type {
  SyncQueueDomainMetrics,
  SyncQueueEnqueueResult,
  SyncQueueOperationSnapshot,
  SyncQueueTelemetry,
};
