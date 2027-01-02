import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { asDexieDatabase } from '@/tests/helpers/dexieTestDatabase';
import { DataFactory } from '@/tests/factories/DataFactory';
import { syncRecordsRange } from '@/services/repositories/recordQueryService';
import { hydrateRangeRecords } from '@/features/admin/services/dataMaintenanceSupport';
import * as persistence from '@/services/repositories/dailyRecordLocalCachePersistence';
import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';

// Remote sync on for this file through the real runtime switch, not a module double.
setFirestoreEnabled(true);

const remote = vi.hoisted(() => vi.fn());
vi.mock('@/services/storage/firestore/firestoreRecordQueries', () => ({
  getRecordsRangeFromFirestore: remote,
  UnconfirmedDailyRecordRangeError: class extends Error {},
}));
vi.mock('@/services/storage/firestore', () => ({ getRecordsRangeFromFirestore: remote }));

const day = (date: string) => DataFactory.createMockDailyRecord(date);
beforeEach(async () => {
  await hospitalDB.dailyRecords.clear();
  await hospitalDB.syncQueue.clear();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await hospitalDB.dailyRecords.clear();
  await hospitalDB.syncQueue.clear();
});

describe.each([syncRecordsRange, hydrateRangeRecords])('batch reader %s', read => {
  it('keeps the last duplicate date durable and returns one row for that date', async () => {
    const first = day('2026-04-01');
    const last = { ...first, medicalHandoffNovedades: 'Última copia sintética' };
    remote.mockResolvedValue([first, last]);
    // One decision per date: the reader answers with the row it stored, not with both copies.
    expect(await read(first.date, first.date)).toEqual([last]);
    expect(await hospitalDB.dailyRecords.toArray()).toEqual([last]);
  });

  it('rolls back an actual partial IndexedDB write', async () => {
    const records = [day('2026-04-01'), day('2026-04-02')];
    remote.mockResolvedValue(records);
    const failSecond = (_key: unknown, record: { date: string }) => {
      if (record.date === records[1].date) throw new Error('synthetic second row failure');
    };
    asDexieDatabase(hospitalDB).dailyRecords.hook('creating', failSecond);
    try {
      await expect(read(records[0].date, records[1].date)).rejects.toThrow();
      expect(await hospitalDB.dailyRecords.count()).toBe(0);
    } finally {
      asDexieDatabase(hospitalDB).dailyRecords.hook('creating').unsubscribe(failSecond);
    }
  });

  it('writes 366 days in a single transaction', async () => {
    const records = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31].flatMap((days, month) =>
      Array.from({ length: days }, (_, index) =>
        day(`2024-${String(month + 1).padStart(2, '0')}-${String(index + 1).padStart(2, '0')}`)
      )
    );
    remote.mockResolvedValue(records);
    const transaction = vi.spyOn(hospitalDB, 'transaction');
    expect(await read('2024-01-01', '2024-12-31')).toEqual(records);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(await hospitalDB.dailyRecords.toArray()).toEqual(records);
  });

  it('rejects the entire batch when an active task has no local copy', async () => {
    const records = [day('2026-04-01'), day('2026-04-02')];
    await hospitalDB.syncQueue.add({
      opId: 'synthetic-missing',
      key: `daily:${records[1].date}`,
      type: 'UPDATE_DAILY_RECORD',
      status: 'PENDING',
      payload: records[1],
      timestamp: 1,
      retryCount: 0,
    });
    const tasks = await hospitalDB.syncQueue.toArray();
    remote.mockResolvedValue(records);
    await expect(read(records[0].date, records[1].date)).rejects.toThrow();
    expect(await hospitalDB.dailyRecords.count()).toBe(0);
    expect(await hospitalDB.syncQueue.toArray()).toEqual(tasks);
  });
});

it.each([false, true])(
  'reads a stored day once and materializes only its queued writes (pending: %s)',
  async pending => {
    const stored = day('2026-04-01');
    await hospitalDB.dailyRecords.put(stored);
    if (pending)
      await hospitalDB.syncQueue.add({
        opId: 'synthetic-pending-read',
        key: 'daily:' + stored.date,
        status: 'PENDING',
        type: 'UPDATE_DAILY_RECORD',
        payload: stored,
        timestamp: 1,
        retryCount: 0,
      });
    const dayReads = vi.spyOn(hospitalDB.dailyRecords, 'get');
    const payloadReads = vi.spyOn(asDexieDatabase(hospitalDB).Collection.prototype, 'toArray');
    const [decision] = await persistence.admitRemoteDailyRecords([
      {
        record: stored,
        remoteRecord: stored,
        expectedBase: { kind: 'stored', record: stored },
      },
    ]);
    expect(decision.status).toEqual(pending ? 'retained_pending' : 'admitted');
    expect(decision.record).toEqual(stored);
    expect([dayReads.mock.calls.length, payloadReads.mock.calls.length]).toEqual([
      1,
      pending ? 1 : 0,
    ]);
  }
);

it('exposes one decision per date with separate remote evidence', async () => {
  const record = day('2026-04-01');
  const remoteRecord = { ...record, medicalHandoffNovedades: 'Evidencia remota sintética' };
  expect(persistence).toHaveProperty('admitRemoteDailyRecords');
  const results = await persistence.admitRemoteDailyRecords([
    { record: remoteRecord, remoteRecord },
    { record, remoteRecord },
  ]);
  expect(results).toEqual([{ date: record.date, status: 'admitted', record, remoteRecord }]);
  expect(await hospitalDB.dailyRecords.toArray()).toEqual([record]);
});

it.each(['retained_pending', 'superseded'] as const)(
  'returns the durable %s row separately from remote evidence',
  async status => {
    const record = day('2026-04-01');
    const remoteRecord = { ...record, medicalHandoffNovedades: 'Remota sintética' };
    await hospitalDB.dailyRecords.put(record);
    if (status === 'retained_pending') {
      await hospitalDB.syncQueue.add({
        opId: 'synthetic-held',
        key: `daily:${record.date}`,
        type: 'UPDATE_DAILY_RECORD',
        status: 'PENDING',
        payload: record,
        timestamp: 1,
        retryCount: 0,
      });
    }
    const tasks = await hospitalDB.syncQueue.toArray();
    const results = await persistence.admitRemoteDailyRecords([
      {
        record: remoteRecord,
        remoteRecord,
        expectedBase: { kind: 'stored', record: null },
      },
    ]);
    // A held write without paths cannot take the server's day under it: the row stays, and the
    // admission says it is not the server's day (W14-H1B, SAVE-01).
    expect(results).toEqual([
      {
        date: record.date,
        status,
        record,
        remoteRecord,
        ...(status === 'retained_pending' ? { serverComposed: false } : {}),
      },
    ]);
    expect(await hospitalDB.dailyRecords.toArray()).toEqual([record]);
    expect(await hospitalDB.syncQueue.toArray()).toEqual(tasks);
  }
);
