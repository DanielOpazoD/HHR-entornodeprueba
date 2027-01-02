import { CLINICAL_DRAFTS_KEY } from '@/services/storage/indexeddb/clinicalDraftStorage';
import {
  ensureDbReady,
  hospitalDB,
  isDatabaseInFallbackMode,
} from '@/services/storage/indexeddb/indexedDbCore';
import { dispatchDailyRecordStoreChanged } from '@/services/storage/indexeddb/indexedDbRecordEvents';
import { localPersistence } from '@/services/storage/localpersistence/localPersistenceService';
import { recordOperationalErrorTelemetry } from '@/services/observability/operationalTelemetryOutcomeRecorder';
import {
  CUDYR_ARCHIVE_RETENTION_TTL_MS,
  markOwnedCudyrArchivesRetained,
  purgeExpiredCudyrArchiveTasks,
} from '@/services/storage/sync/cudyrArchiveOutbox';

export const RETAINED_SYNC_QUEUE_TTL_MS = CUDYR_ARCHIVE_RETENTION_TTL_MS;

/**
 * Purges retained ARCHIVE_CUDYR captures from closed sessions that exceeded the 72 h TTL.
 */
export const purgeExpiredRetainedSyncQueueTasks = async (now = Date.now()): Promise<number> => {
  await ensureDbReady();
  return purgeExpiredCudyrArchiveTasks(now);
};

const USER_SCOPED_SETTINGS_KEYS = [
  CLINICAL_DRAFTS_KEY,
  'censusEmailRecipients',
  'censusEmailActiveRecipientListId',
] as const;

/**
 * Clears local read cache (`dailyRecords`), audit logs, local error logs, and user-scoped settings
 * (including encrypted session drafts) on logout while preserving owner-scoped `ARCHIVE_CUDYR`
 * outbox snapshots up to 72 h so immutable CUDYR captures are never lost on shared workstations.
 */
export const clearSessionDailyRecords = async (ownerKey: string | null): Promise<void> => {
  try {
    await ensureDbReady();
    if (isDatabaseInFallbackMode()) {
      localPersistence.records.clear();
      USER_SCOPED_SETTINGS_KEYS.forEach(key => localPersistence.settings.save(key, null));
      await purgeExpiredCudyrArchiveTasks();
      await markOwnedCudyrArchivesRetained(ownerKey);
      await hospitalDB.transaction('rw', hospitalDB.auditLogs, hospitalDB.errorLogs, async () => {
        await hospitalDB.auditLogs.clear();
        await hospitalDB.errorLogs.clear();
      });
    } else {
      await purgeExpiredCudyrArchiveTasks();
      await markOwnedCudyrArchivesRetained(ownerKey);
      await hospitalDB.transaction(
        'rw',
        [hospitalDB.dailyRecords, hospitalDB.auditLogs, hospitalDB.errorLogs, hospitalDB.settings],
        async () => {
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
