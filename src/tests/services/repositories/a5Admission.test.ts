import { dailyRecordReadLogger } from '@/services/repositories/repositoryLoggers';
import { captureAuthoringSession } from '@/services/session/authoringSession';
import 'fake-indexeddb/auto';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { DataFactory } from '@/tests/factories/DataFactory';
import * as readService from '@/services/repositories/dailyRecordRepositoryReadService';
import * as patchPreparation from '@/services/repositories/dailyRecordPersistencePreparation';
import { updatePartialDetailed } from '@/services/repositories/dailyRecordRepositoryWriteService';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { getForDateWithMeta } from '@/services/repositories/dailyRecordRepositoryReadService';
import { initializeDayDetailed } from '@/services/repositories/dailyRecordRepositoryInitializationService';
import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';

// Remote sync on for this file through the real runtime switch, not a module double.
setFirestoreEnabled(true);
const wire = vi.hoisted(() => ({ fail: false, changeOwner: false }));
vi.mock('@/services/storage/firestore/firestoreRecordQueries', () => ({
  getRecordFromFirestore: vi.fn(async (date: string) =>
    DataFactory.createMockDailyRecord(date, {
      lastUpdated: '2026-10-24T12:00:00.000Z',
      nursesDayShift: ['SERVER'],
    })
  ),
  getRecordFromFirestoreDetailed: vi.fn(async (date: string) => {
    if (wire.changeOwner) localStorage.setItem('hhr_session_owner_v1', 'user:synthetic-other');
    if (wire.fail) throw new Error('Synthetic network failure');
    return {
      record: DataFactory.createMockDailyRecord(date, {
        lastUpdated: '2026-10-24T12:00:00.000Z',
        nursesDayShift: ['SERVER'],
      }),
      serverConfirmed: true,
    };
  }),
}));
const date = '2026-10-24';
beforeEach(async () => {
  wire.fail = false;
  wire.changeOwner = false;
  localStorage.clear();
  localStorage.setItem('hhr_session_owner_v1', 'user:synthetic-a5');
  await hospitalDB.syncQueue.clear();
  await hospitalDB.dailyRecords.clear();
});
afterEach(async () => {
  await hospitalDB.syncQueue.clear();
  await hospitalDB.dailyRecords.clear();
  vi.restoreAllMocks();
});
async function patchBase(): Promise<DailyRecord | null> {
  let base: DailyRecord | null = null;
  vi.spyOn(patchPreparation, 'preparePatchedRecordPersistence').mockImplementation(record => {
    base = record;
    throw new Error('Synthetic stop before mutation');
  });
  await expect(
    updatePartialDetailed(
      date,
      { handoffNovedadesDayShift: 'Synthetic patch' },
      { authoringSession: captureAuthoringSession() }
    )
  ).rejects.toThrow('Synthetic stop before mutation');
  return base;
}
for (const path of ['P', 'B', 'I'] as const) {
  for (const holder of [false, true]) {
    it(`${path} uses admission with holder=${holder}`, async () => {
      const local = DataFactory.createMockDailyRecord(date, {
        lastUpdated: '2026-10-24T23:00:00.000Z',
        nursesDayShift: ['LOCAL'],
      });
      await hospitalDB.dailyRecords.put(local);
      if (holder)
        await hospitalDB.syncQueue.add({
          opId: 'synthetic-a5-holder',
          type: 'UPDATE_DAILY_RECORD',
          key: `daily:${date}`,
          payload: local,
          status: 'FAILED',
          retryCount: 3,
          timestamp: 1,
        });
      const tasks = await hospitalDB.syncQueue.toArray();
      if (path === 'I') vi.spyOn(readService, 'getForDate').mockResolvedValueOnce(null);
      const result =
        path === 'P'
          ? await getForDateWithMeta(date)
          : path === 'B'
            ? { record: await patchBase() }
            : await initializeDayDetailed(date);
      expect(result.record?.nursesDayShift).toEqual([holder ? 'LOCAL' : 'SERVER']);
      expect(await hospitalDB.dailyRecords.get(date)).toEqual(result.record);
      expect(await hospitalDB.syncQueue.toArray()).toEqual(tasks);
    });
  }
}
it('a remote read does not admit after owner changes during network', async () => {
  wire.changeOwner = true;
  await expect(getForDateWithMeta(date, true)).rejects.toThrow('La sesión o la observación cambió');
  expect(await hospitalDB.dailyRecords.get(date)).toBeUndefined();
});
it('I rejects failed remote evidence instead of creating a day', async () => {
  wire.fail = true;
  vi.spyOn(readService, 'getForDate').mockResolvedValueOnce(null);
  await expect(initializeDayDetailed(date)).rejects.toThrow('Synthetic network failure');
  expect(await hospitalDB.dailyRecords.get(date)).toBeUndefined();
});

it('B uses the durable local base after a failed remote read', async () => {
  const local = DataFactory.createMockDailyRecord(date);
  await hospitalDB.dailyRecords.put(local);
  wire.fail = true;
  expect(await patchBase()).toEqual(local);
});
it('B preserves the real read error when no local base exists', async () => {
  wire.fail = true;
  await expect(
    updatePartialDetailed(
      date,
      { handoffNovedadesDayShift: 'Synthetic patch' },
      { authoringSession: captureAuthoringSession() }
    )
  ).rejects.toThrow('Synthetic network failure');
  expect(await hospitalDB.dailyRecords.get(date)).toBeUndefined();
});

it('keeps the exact stored day with retry metadata on a failed fetch', async () => {
  const local = DataFactory.createMockDailyRecord(date, { schemaVersion: 1 });
  await hospitalDB.dailyRecords.put(local);
  const warn = vi.spyOn(dailyRecordReadLogger, 'warn');
  wire.fail = true;
  const result = await getForDateWithMeta(date);
  expect(result.record).toEqual(local);
  expect(result).toMatchObject({
    source: 'indexeddb',
    serverConfirmed: false,
    consistencyState: 'local_authoritative',
    retryability: 'automatic_retry',
    recoveryAction: 'defer_remote_sync',
    repairApplied: true,
  });
  expect(warn).toHaveBeenCalledWith(expect.stringContaining(date), expect.any(Error));
});

it('does not return the previous session’s local fallback when the fetch fails after sign-out', async () => {
  await hospitalDB.dailyRecords.put(DataFactory.createMockDailyRecord(date));
  wire.changeOwner = wire.fail = true;
  await expect(getForDateWithMeta(date)).rejects.toThrow(/sesión/);
});
