import { ensureDbReady, hospitalDB as db } from '@/services/storage/indexeddb/indexedDbCore';
import { dispatchDailyRecordStoreChanged } from '@/services/storage/indexeddb/indexedDbRecordEvents';

/**
 * Test-only IndexedDB reset helpers. Production code must never expose
 * unconditional wipe functions for local daily records or audit logs (SAVE-03).
 */
export const clearAllRecordsForTests = async (): Promise<void> => {
  await ensureDbReady();
  await db.dailyRecords.clear();
  dispatchDailyRecordStoreChanged({ operation: 'clear' });
};

export const clearAuditLogsForTests = async (): Promise<void> => {
  await ensureDbReady();
  await db.auditLogs.clear();
};
