import { vi } from 'vitest';
import {
  ensureDbReady,
  hospitalDB as db,
  isDatabaseInFallbackMode,
} from '@/services/storage/indexeddb/indexedDbCore';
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

/**
 * Forces the real production open-failure recovery transition into the in-memory mock database
 * (including its in-memory `transaction` implementation) instead of merely spying on the flag.
 */
export const enterMemoryFallbackForTests = async (): Promise<void> => {
  vi.useFakeTimers();
  try {
    db.close({ disableAutoOpen: true });
    const openSpy = vi.spyOn(db, 'open').mockRejectedValue(new Error('Synthetic IDB open failure'));
    let settled = false;
    const ready = ensureDbReady({ forceHealthCheck: true }).finally(() => {
      settled = true;
    });
    while (!settled) {
      await vi.advanceTimersByTimeAsync(500);
    }
    await ready;
    // Cancel the background recovery timer scheduled on entering fallback so the test stays in memory.
    vi.clearAllTimers();
    openSpy.mockRestore();
  } finally {
    vi.useRealTimers();
  }
  if (!isDatabaseInFallbackMode() || db.dailyRecords.db !== undefined) {
    throw new Error('Failed to enter real in-memory IndexedDB fallback mode.');
  }
};

/** Restores the real IndexedDB instance after `enterMemoryFallbackForTests`. */
export const restoreIndexedDbAfterFallbackForTests = async (): Promise<void> => {
  if (!isDatabaseInFallbackMode()) return;
  await ensureDbReady({ allowRecoveryWhenMock: true, forceHealthCheck: true });
};
