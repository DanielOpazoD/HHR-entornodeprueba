// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataFactory } from '@/tests/factories/DataFactory';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { importDataJSONDetailed } from '@/services/exporters/exportImportJson';
import { executeImportJsonBackup } from '@/hooks/controllers/fileImportFeedbackController';
import { setFirestoreSyncState } from '@/services/repositories/repositoryConfig';
import { admitSyntheticSession, clearSyntheticSession } from '@/tests/utils/syntheticSession';
import type { DailyRecord } from '@/types/domain/dailyRecord';

const remote = vi.hoisted(() => ({
  saveRecordToFirestore: vi.fn(),
  getRecordFromFirestore: vi.fn(),
}));

vi.mock('@/services/storage/firestore/firestoreRecordWrites', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/storage/firestore/firestoreRecordWrites')>()),
  saveRecordToFirestore: (...args: unknown[]) => remote.saveRecordToFirestore(...args),
}));

vi.mock('@/services/storage/firestore/firestoreRecordQueries', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/storage/firestore/firestoreRecordQueries')>()),
  getRecordFromFirestore: (...args: unknown[]) => remote.getRecordFromFirestore(...args),
}));

const dates = ['2026-10-24', '2026-10-25'];
const makeDay = (date: string, overrides: Partial<DailyRecord> = {}): DailyRecord => {
  const base = DataFactory.createMockDailyRecord(date, {
    lastUpdated: `${date}T12:00:00.000Z`,
    ...overrides,
  });
  return {
    ...base,
    beds: {
      R4: DataFactory.createMockPatient('R4', {
        patientName: 'Paciente Sintético A',
        rut: '11.111.111-1',
        clinicalEpisodeId: `ep-${date}-r4`,
      }),
    },
  };
};
const records = () => dates.map(date => makeDay(date));
const toFile = (days: DailyRecord[]) =>
  new File([JSON.stringify(Object.fromEntries(days.map(r => [r.date, r])))], 'synthetic.json');

describe('online-first JSON backup import', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    admitSyntheticSession('user:synthetic', 'session-import-1');
    setFirestoreSyncState({ mode: 'enabled', reason: 'ready' });
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    await hospitalDB.open();
    await hospitalDB.syncQueue.clear();
    await hospitalDB.dailyRecords.clear();
    remote.getRecordFromFirestore.mockResolvedValue(null);
    remote.saveRecordToFirestore.mockImplementation(async (record: DailyRecord) => ({
      recordState: {
        record,
        lastUpdated: record.lastUpdated,
        meta: { revision: 2 },
      },
    }));
  });

  afterEach(async () => {
    setFirestoreSyncState({ mode: 'enabled', reason: 'ready' });
    clearSyntheticSession();
    vi.restoreAllMocks();
    await hospitalDB.syncQueue.clear();
    await hospitalDB.dailyRecords.clear();
  });

  it('saves every imported day directly via server authority with backup_restore origin and zero syncQueue writes', async () => {
    const days = records();
    const result = await importDataJSONDetailed(toFile(days));

    expect(result).toMatchObject({ success: true, outcome: 'clean', importedCount: 2 });
    expect(remote.saveRecordToFirestore).toHaveBeenCalledTimes(2);
    expect(remote.saveRecordToFirestore).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ date: dates[0] }),
      days[0].lastUpdated,
      expect.objectContaining({
        origin: 'backup_restore',
        syncContract: expect.objectContaining({
          expectedVersion: days[0].lastUpdated,
          changedPaths: ['*'],
        }),
      })
    );
    expect(remote.saveRecordToFirestore).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ date: dates[1] }),
      days[1].lastUpdated,
      expect.objectContaining({ origin: 'backup_restore' })
    );
    expect(await hospitalDB.syncQueue.count()).toBe(0);
    expect((await hospitalDB.dailyRecords.get(dates[0]))?.date).toBe(dates[0]);
    expect((await hospitalDB.dailyRecords.get(dates[1]))?.date).toBe(dates[1]);
  });

  it('blocks backup import when offline without enqueuing or mutating local dailyRecords', async () => {
    setFirestoreSyncState({ mode: 'local_only', reason: 'offline' });
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });

    const outcome = await executeImportJsonBackup(toFile(records()));

    expect(outcome.status).toBe('failed');
    expect(outcome.data).toMatchObject({
      success: false,
      outcome: 'blocked',
      importedCount: 0,
    });
    expect(remote.saveRecordToFirestore).not.toHaveBeenCalled();
    expect(await hospitalDB.dailyRecords.count()).toBe(0);
    expect(await hospitalDB.syncQueue.count()).toBe(0);
  });

  it('reports partial commit with failed remaining dates when a later server write fails', async () => {
    remote.saveRecordToFirestore
      .mockImplementationOnce(async (record: DailyRecord) => ({
        recordState: { record, lastUpdated: record.lastUpdated, meta: { revision: 2 } },
      }))
      .mockRejectedValueOnce(
        Object.assign(new Error('synthetic server failure'), { code: 'unavailable' })
      );

    const result = await importDataJSONDetailed(toFile(records()));

    expect(result).toMatchObject({
      success: true,
      outcome: 'partial',
      importedCount: 1,
      pendingDates: [dates[1]],
      skippedEntries: [dates[1]],
    });
    expect(await hospitalDB.syncQueue.count()).toBe(0);
  });

  it('blocks the import with zero imported when the first server write fails', async () => {
    remote.saveRecordToFirestore.mockRejectedValueOnce(
      Object.assign(new Error('synthetic server failure'), { code: 'unavailable' })
    );

    const result = await importDataJSONDetailed(toFile(records()));

    expect(result).toMatchObject({ success: false, outcome: 'blocked', importedCount: 0 });
    expect(await hospitalDB.syncQueue.count()).toBe(0);
  });

  it('blocks import if the authoring session changes while the first day is in flight', async () => {
    remote.saveRecordToFirestore.mockImplementationOnce(async (record: DailyRecord) => {
      admitSyntheticSession('user:other', 'session-import-2');
      return {
        recordState: { record, lastUpdated: record.lastUpdated, meta: { revision: 2 } },
      };
    });

    const result = await importDataJSONDetailed(toFile(records()));

    expect(result).toMatchObject({ success: false, outcome: 'blocked', importedCount: 0 });
    expect(remote.saveRecordToFirestore).toHaveBeenCalledTimes(1);
    expect(await hospitalDB.syncQueue.count()).toBe(0);
  });

  it('reports partial import with server-committed count when local cache mirror fails after confirmation', async () => {
    vi.spyOn(hospitalDB.dailyRecords, 'put').mockRejectedValueOnce(
      new DOMException('synthetic quota', 'QuotaExceededError')
    );

    const result = await importDataJSONDetailed(toFile([makeDay(dates[0])]));

    expect(result).toMatchObject({
      success: true,
      outcome: 'partial',
      importedCount: 1,
      skippedEntries: [],
    });
    expect(await hospitalDB.syncQueue.count()).toBe(0);
  });

  it('skips an older non-split backup entry when the local day already uses clinicalDerivedLayout', async () => {
    const splitLocal = makeDay(dates[0], {
      lastUpdated: `${dates[0]}T15:00:00.000Z`,
      clinicalDerivedLayout: { version: 1, generation: 'gen_synthetic_split' },
    });
    await hospitalDB.dailyRecords.put(splitLocal);

    const result = await importDataJSONDetailed(toFile(records()));

    expect(result).toMatchObject({
      success: true,
      outcome: 'partial',
      importedCount: 1,
      skippedEntries: [dates[0]],
    });
    expect(remote.saveRecordToFirestore).toHaveBeenCalledTimes(1);
    expect(remote.saveRecordToFirestore).toHaveBeenCalledWith(
      expect.objectContaining({ date: dates[1] }),
      expect.any(String),
      expect.objectContaining({ origin: 'backup_restore' })
    );
    expect(await hospitalDB.syncQueue.count()).toBe(0);
  });
});
