import { CLINICAL_DRAFTS_KEY } from '@/services/storage/indexeddb/clinicalDraftStorage';
import {
  ensureDbReady,
  hospitalDB,
  isDatabaseInFallbackMode,
} from '@/services/storage/indexeddb/indexedDbCore';
import { dispatchDailyRecordStoreChanged } from '@/services/storage/indexeddb/indexedDbRecordEvents';
import { localPersistence } from '@/services/storage/localpersistence/localPersistenceService';
import { recordOperationalErrorTelemetry } from '@/services/observability/operationalTelemetryOutcomeRecorder';
import { sessionClosedTaskState } from '@/services/storage/sync/syncQueueTaskFactory';
import {
  holdsDailyRecordProjection,
  purgeExpiredRetainedSyncQueueTasks as purgeExpiredInQuarantine,
  RETAINED_SYNC_QUEUE_TTL_MS,
} from '@/services/storage/sync/dexieSyncQueueQuarantine';
import type { SyncTask } from '@/services/storage/syncQueueTypes';

export { RETAINED_SYNC_QUEUE_TTL_MS };

/** A whole-day write that still holds the stored day, whose copy logout clears. */
const holdsClearedDay = (task: SyncTask): boolean => {
  const date = (task.payload as { date?: unknown } | null | undefined)?.date;
  return typeof date === 'string' && holdsDailyRecordProjection(task, date);
};

/**
 * Purges retained tasks from closed sessions that exceeded the 72 h TTL so
 * uncollected clinical payloads never linger indefinitely on shared PCs.
 */
export const purgeExpiredRetainedSyncQueueTasks = async (now = Date.now()): Promise<number> => {
  await ensureDbReady();
  return purgeExpiredInQuarantine(now);
};

/**
 * Keep owned edits recoverable after logout, without allowing the next actor to publish them.
 * Every day write, of any owner, loses its stored copy with the days: it is released and blocked,
 * with no attempt left to continue, so no session reads, absorbs or publishes it as that day again
 * and its owner finds it ready for review (subject to the 72 h retention TTL).
 */
const preserveSessionSyncQueue = async (
  ownerKey: string | null,
  now = Date.now()
): Promise<void> => {
  await purgeExpiredInQuarantine(now);
  for (const task of await hospitalDB.syncQueue.toArray()) {
    if (task.id === undefined || task.status === 'RETIRED') continue;
    const owned = !task.ownerKey || task.ownerKey === ownerKey;
    const releases = holdsClearedDay(task);
    if (!owned && !releases) continue;
    const transitionsToClosed = task.status === 'PENDING' || task.status === 'PROCESSING';
    await hospitalDB.syncQueue.update(task.id, {
      ...(releases ? { projectionReleased: true as const } : {}),
      // Unattributed legacy work is not silently adopted by the person signing in next.
      ...(owned ? { ownerKey: task.ownerKey || `unattributed:${task.opId}` } : {}),
      // Repeated closures must not extend the retention of a blocked task.
      ...(transitionsToClosed ? sessionClosedTaskState() : {}),
      retainedAt: transitionsToClosed ? now : (task.retainedAt ?? now),
    });
  }
};

const USER_SCOPED_SETTINGS_KEYS = [
  CLINICAL_DRAFTS_KEY,
  'censusEmailRecipients',
  'censusEmailActiveRecipientListId',
] as const;

/**
 * Clears every stored day, audit log, local error log and user-scoped settings while keeping
 * recent unsent queue work recoverable (up to 72 h), in one transaction when IndexedDB is active:
 * either all commit or none does. Any failure fails the logout, keeping the next person out until
 * retry succeeds.
 */
export const clearSessionDailyRecords = async (ownerKey: string | null): Promise<void> => {
  try {
    await ensureDbReady();
    if (isDatabaseInFallbackMode()) {
      // No transaction spans the fallback store. Days go first: patient data leaves this browser
      // even if the queue step fails, and a failed clear has not changed the queue. The failed
      // cleanup stands this document's queue worker down until this step succeeds on retry.
      localPersistence.records.clear();
      USER_SCOPED_SETTINGS_KEYS.forEach(key => localPersistence.settings.save(key, null));
      await hospitalDB.transaction(
        'rw',
        hospitalDB.syncQueue,
        hospitalDB.auditLogs,
        hospitalDB.errorLogs,
        async () => {
          await preserveSessionSyncQueue(ownerKey);
          await hospitalDB.auditLogs.clear();
          await hospitalDB.errorLogs.clear();
        }
      );
    } else {
      await hospitalDB.transaction(
        'rw',
        [
          hospitalDB.dailyRecords,
          hospitalDB.auditLogs,
          hospitalDB.errorLogs,
          hospitalDB.settings,
          hospitalDB.syncQueue,
        ],
        async () => {
          await preserveSessionSyncQueue(ownerKey);
          await hospitalDB.dailyRecords.clear();
          await hospitalDB.auditLogs.clear();
          await hospitalDB.errorLogs.clear();
          await hospitalDB.settings.bulkDelete([...USER_SCOPED_SETTINGS_KEYS]);
        }
      );
    }
  } catch (error) {
    recordOperationalErrorTelemetry('indexeddb', 'indexeddb_clear_all_records', error, {
      code: 'indexeddb_clear_all_records_failed',
      message: 'No fue posible limpiar los registros locales.',
      severity: 'warning',
    });
    throw error;
  }
  dispatchDailyRecordStoreChanged({ operation: 'clear' });
};
