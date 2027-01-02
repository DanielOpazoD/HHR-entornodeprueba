import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { DataFactory } from '@/tests/factories/DataFactory';
import { syncRecordsRange } from '@/services/repositories/recordQueryService';

const remote = vi.hoisted(() => vi.fn());
vi.mock('@/services/storage/firestore/firestoreRecordQueries', () => ({
  getRecordsRangeFromFirestore: remote,
  UnconfirmedDailyRecordRangeError: class extends Error {},
}));

const date = '2026-04-02';
const record = (note: string) =>
  DataFactory.createMockDailyRecord(date, { medicalHandoffNovedades: note });

describe('range download with real local storage', () => {
  beforeEach(async () => {
    await hospitalDB.dailyRecords.clear();
    await hospitalDB.syncQueue.clear();
    remote.mockReset();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await hospitalDB.dailyRecords.clear();
    await hospitalDB.syncQueue.clear();
  });

  it('rejects, storing nothing, when the local write fails', async () => {
    const local = record('Nota local anterior');
    await hospitalDB.dailyRecords.put(local);
    remote.mockResolvedValue([record('Remota'), { ...record('Remota'), date: '2026-04-03' }]);
    vi.spyOn(hospitalDB.dailyRecords, 'bulkPut').mockRejectedValue(
      new Error('synthetic storage failure')
    );
    await expect(syncRecordsRange(date, '2026-04-03')).rejects.toThrow('synthetic storage failure');
    expect(await hospitalDB.dailyRecords.toArray()).toEqual([local]);
  });

  it('stores remote days unchanged', async () => {
    const records = [record('Remota')];
    remote.mockResolvedValue(records);
    expect(await syncRecordsRange(date, date)).toEqual(records);
    expect(await hospitalDB.dailyRecords.toArray()).toEqual(records);
  });

  it('downloads 366 days in one transaction and replaces stale local cache online-first', async () => {
    const records = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31].flatMap((days, month) =>
      Array.from({ length: days }, (_, day) => ({
        ...record('Remota'),
        date: `2024-${String(month + 1).padStart(2, '0')}-${String(day + 1).padStart(2, '0')}`,
      }))
    );
    const local = { ...record('Cache local obsoleta'), date: '2024-06-01' };
    await hospitalDB.dailyRecords.put(local);
    remote.mockResolvedValue(records);
    const transaction = vi.spyOn(hospitalDB, 'transaction');
    const result = await syncRecordsRange('2024-01-01', '2024-12-31');
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(result).toEqual(records);
    expect(await hospitalDB.dailyRecords.count()).toBe(366);
    expect(await hospitalDB.dailyRecords.get(local.date)).toEqual(
      records.find(day => day.date === local.date)
    );
  });

  it('returns an empty remote range without writing', async () => {
    remote.mockResolvedValue([]);
    const write = vi.spyOn(hospitalDB.dailyRecords, 'bulkPut');
    expect(await syncRecordsRange(date, date)).toEqual([]);
    expect(write).not.toHaveBeenCalled();
  });
});
