// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  ensureDbReady: vi.fn(),
  isDatabaseInFallbackMode: vi.fn(),
  uniqueKeys: vi.fn(),
  deleteRecord: vi.fn(),
  syncQueueToArray: vi.fn(),
}));

vi.mock('@/services/storage/indexeddb/indexedDbCore', () => ({
  ensureDbReady: mocks.ensureDbReady,
  isDatabaseInFallbackMode: mocks.isDatabaseInFallbackMode,
  hospitalDB: {
    dailyRecords: {
      where: () => ({
        between: () => ({
          uniqueKeys: mocks.uniqueKeys,
        }),
      }),
      delete: mocks.deleteRecord,
    },
    syncQueue: {
      toArray: mocks.syncQueueToArray,
    },
  },
}));

import {
  LOCAL_DAILY_RECORD_PRUNE_LAST_RUN_KEY,
  pruneOldSyncedLocalDailyRecords,
} from '@/services/storage/indexeddb/indexedDbLocalHygieneService';

describe('indexedDbLocalHygieneService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    mocks.ensureDbReady.mockResolvedValue(undefined);
    mocks.isDatabaseInFallbackMode.mockReturnValue(false);
    mocks.uniqueKeys.mockResolvedValue([]);
    mocks.deleteRecord.mockResolvedValue(undefined);
    mocks.syncQueueToArray.mockResolvedValue([]);
  });

  afterEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('prunes old synced dailyRecords while preserving syncQueue, pending patches, and activeDate', async () => {
    mocks.uniqueKeys.mockResolvedValue([
      '2025-01-10', // prunable
      '2025-02-15', // protected by syncQueue task.key
      '2025-03-01', // protected by syncQueue payload.date
      '2025-03-10', // protected by localStorage pending patch
      '2025-04-01', // protected as activeDate
    ]);
    mocks.syncQueueToArray.mockResolvedValue([
      { id: 1, key: 'dailyRecord:2025-02-15', payload: {} },
      { id: 2, key: 'other', payload: { date: '2025-03-01' } },
    ]);
    window.localStorage.setItem(
      'hhr_pending_daily_record_patches_v1',
      JSON.stringify({ '2025-03-10': { 'beds.R1.pathology': 'Pendiente' } })
    );

    const prunedCount = await pruneOldSyncedLocalDailyRecords({
      activeDate: '2025-04-01',
      todayIso: '2026-12-03',
      nowMs: 1_700_000_000_000,
    });

    expect(prunedCount).toBe(1);
    expect(mocks.deleteRecord).toHaveBeenCalledTimes(1);
    expect(mocks.deleteRecord).toHaveBeenCalledWith('2025-01-10');
    expect(window.localStorage.getItem(LOCAL_DAILY_RECORD_PRUNE_LAST_RUN_KEY)).toBe(
      '1700000000000'
    );

    // Throttled within 24h unless forced.
    mocks.deleteRecord.mockClear();
    const skippedCount = await pruneOldSyncedLocalDailyRecords({
      activeDate: '2025-04-01',
      todayIso: '2026-12-03',
      nowMs: 1_700_000_000_000 + 60_000,
    });
    expect(skippedCount).toBe(0);
    expect(mocks.deleteRecord).not.toHaveBeenCalled();
  });
});
