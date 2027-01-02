// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { PENDING_DAILY_RECORD_PATCH_STORAGE_KEY } from '@/shared/storage/pendingDailyRecordPatchKey';
import { hospitalDB as db } from '@/services/storage/indexeddb/indexedDbCore';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { SyncTask } from '@/services/storage/syncQueueTypes';
import {
  LOCAL_DAILY_RECORD_PRUNE_LAST_RUN_KEY,
  pruneOldSyncedLocalDailyRecords,
} from '@/services/storage/indexeddb/indexedDbLocalHygieneService';

describe('indexedDbLocalHygieneService', () => {
  beforeEach(async () => {
    localStorage.clear();
    await db.dailyRecords.clear();
    await db.syncQueue.clear();
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('prunes old cached dailyRecords while preserving recent days, pending patches, activeDate, and syncQueue rows', async () => {
    const dates = [
      '2025-01-10', // prunable
      '2025-02-15', // prunable even when an unrelated syncQueue row exists
      '2025-03-10', // protected by localStorage pending patch
      '2025-04-01', // protected as activeDate
      '2026-11-20', // protected by retention window
    ];
    await db.dailyRecords.bulkPut(dates.map(date => ({ date, beds: {} }) as DailyRecord));
    await db.syncQueue.bulkPut([
      { id: 1, key: 'cudyr:2025-02-15', type: 'ARCHIVE_CUDYR', payload: {} },
    ] as SyncTask[]);
    window.localStorage.setItem(
      PENDING_DAILY_RECORD_PATCH_STORAGE_KEY,
      JSON.stringify({ '2025-03-10': { 'beds.R1.pathology': 'Pendiente' } })
    );

    const prunedCount = await pruneOldSyncedLocalDailyRecords({
      activeDate: '2025-04-01',
      todayIso: '2026-12-03',
      nowMs: 1_700_000_000_000,
    });

    expect(prunedCount).toBe(2);
    expect((await db.dailyRecords.toArray()).map(record => record.date)).toEqual(dates.slice(2));
    expect(await db.syncQueue.count()).toBe(1);
    expect(window.localStorage.getItem(LOCAL_DAILY_RECORD_PRUNE_LAST_RUN_KEY)).toBe(
      '1700000000000'
    );

    // Throttled within 24h unless forced.
    await db.dailyRecords.put({ date: dates[0], beds: {} } as DailyRecord);
    const skippedCount = await pruneOldSyncedLocalDailyRecords({
      activeDate: '2025-04-01',
      todayIso: '2026-12-03',
      nowMs: 1_700_000_000_000 + 60_000,
    });
    expect(skippedCount).toBe(0);
    expect(await db.dailyRecords.count()).toBe(4);
  });

  it.each(['{', 'null', '[]', 'denied'])(
    'defers cleanup when pending patches are unreadable (%s)',
    async raw => {
      await db.dailyRecords.put({ date: '2025-01-01', beds: {} } as DailyRecord);
      if (raw === 'denied') {
        vi.spyOn(window.localStorage, 'getItem').mockImplementationOnce(() => {
          throw new DOMException('Denied', 'SecurityError');
        });
      } else {
        localStorage.setItem(PENDING_DAILY_RECORD_PATCH_STORAGE_KEY, raw);
      }
      const options = { todayIso: '2026-12-03' };
      expect(await pruneOldSyncedLocalDailyRecords({ ...options, force: true })).toBe(0);
      expect(await db.dailyRecords.count()).toBe(1);
      expect(localStorage.getItem(LOCAL_DAILY_RECORD_PRUNE_LAST_RUN_KEY)).toBeNull();
      localStorage.removeItem(PENDING_DAILY_RECORD_PATCH_STORAGE_KEY);
      expect(await pruneOldSyncedLocalDailyRecords(options)).toBe(1);
    }
  );

  it('prunes a full year of old cached dailyRecords without scanning syncQueue', async () => {
    const days = Array.from({ length: 365 }, (_, i) =>
      new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10)
    );
    await db.dailyRecords.bulkPut(days.map(date => ({ date, beds: {} }) as DailyRecord));
    const toArraySpy = vi.spyOn(db.syncQueue, 'toArray');
    const toCollectionSpy = vi.spyOn(db.syncQueue, 'toCollection');

    expect(
      await pruneOldSyncedLocalDailyRecords({ activeDate: days[0], todayIso: '2026-12-03' })
    ).toBe(364);
    expect(await db.dailyRecords.count()).toBe(1);
    expect(toArraySpy).not.toHaveBeenCalled();
    expect(toCollectionSpy).not.toHaveBeenCalled();
  });

  it('preserves a day written concurrently while the prune transaction is active', async () => {
    const date = '2025-01-01';
    await db.dailyRecords.put({ date, beds: {} } as DailyRecord);
    const originalWhere = db.dailyRecords.where.bind(db.dailyRecords);
    let save: Promise<void> | undefined;
    vi.spyOn(db.dailyRecords, 'where').mockImplementationOnce(((index: string) => {
      const clause = originalWhere(index);
      const originalBetween = clause.between.bind(clause);
      vi.spyOn(clause, 'between').mockImplementationOnce((...args) => {
        const collection = originalBetween(...args);
        const originalUniqueKeys = collection.uniqueKeys.bind(collection);
        vi.spyOn(collection, 'uniqueKeys').mockImplementationOnce(async () => {
          const keys = await originalUniqueKeys();
          save = Dexie.ignoreTransaction(() =>
            db.dailyRecords.put({ date, beds: {}, lastUpdated: 'new' } as DailyRecord)
          ).then(() => undefined);
          return keys;
        });
        return collection;
      });
      return clause;
    }) as typeof db.dailyRecords.where);

    expect(await pruneOldSyncedLocalDailyRecords({ todayIso: '2026-12-03' })).toBe(1);
    await save;
    expect(await db.dailyRecords.get(date)).toMatchObject({ lastUpdated: 'new' });
  });

  it('rolls back a failed cleanup and permits a retry', async () => {
    await db.dailyRecords.put({ date: '2025-01-01', beds: {} } as DailyRecord);
    vi.spyOn(db.dailyRecords, 'bulkDelete').mockRejectedValueOnce(new Error('interrupted'));
    expect(await pruneOldSyncedLocalDailyRecords({ todayIso: '2026-12-03' })).toBe(0);
    expect(localStorage.getItem(LOCAL_DAILY_RECORD_PRUNE_LAST_RUN_KEY)).toBeNull();
    expect(await pruneOldSyncedLocalDailyRecords({ todayIso: '2026-12-03' })).toBe(1);
  });
});
