/**
 * Canonical sync queue entrypoint.
 *
 * This is the canonical sync queue surface.
 */

export {
  completeDirectDailyRecordSyncTask,
  ackDailyRecordSyncTask,
  adoptAuthoritativeDailyRecordAtomically,
  discardQuarantinedSyncTask,
  retryQuarantinedSyncTask,
  ensureSyncQueueOnlineListener,
  getSyncQueueAlertCounts,
  getSyncQueueStats,
  getSyncQueueTelemetry,
  isConflictSyncError,
  isRetryableSyncError,
  listRecentSyncQueueOperations,
  processSyncQueue,
  queueDailyRecordSyncTaskWithLocalRecord,
  replacePendingDailyRecordSyncTaskWithLocalRecord,
  queueSyncTask,
  releaseDailyRecordPreOutboxHold,
  renewDailyRecordPreOutboxHold,
} from '@/services/storage/sync/publicSyncQueue';

export type {
  PendingDailyRecordSyncTaskIdentity,
  PendingDailyRecordSyncTaskSnapshot,
  SyncQueueEnqueueResult,
} from '@/services/storage/sync/syncQueuePorts';

export type {
  SyncQueueOperationSnapshot,
  SyncQueueTelemetry,
} from '@/services/storage/sync/publicSyncQueue';
