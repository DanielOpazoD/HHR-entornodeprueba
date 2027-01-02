import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { getForDateWithMeta } from '@/services/repositories/dailyRecordRepositoryReadService';
import { subscribeDetailed } from '@/services/repositories/dailyRecordRepositorySyncService';
import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import { docToRecord } from '@/services/storage/firestore/firestoreShared';
import * as migrations from '@/services/repositories/dataMigration';

const wire = vi.hoisted(() => ({
  remote: null as DailyRecord | null,
  emit: undefined as
    | undefined
    | ((
        record: DailyRecord | null,
        pending: boolean,
        metadata: { fromCache: boolean; hasPendingWrites: boolean }
      ) => void),
}));

// Only the remote SDK delivery is substituted (with the same document conversion as the
// real reader/listener); admission, preparation and Dexie are real.
vi.mock('@/services/storage/firestore/firestoreRecordQueries', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/storage/firestore/firestoreRecordQueries')>()),
  getRecordFromFirestoreDetailed: vi.fn(async (date: string) => ({
    record: wire.remote
      ? docToRecord(structuredClone(wire.remote) as unknown as Record<string, unknown>, date)
      : null,
    serverConfirmed: true,
  })),
  subscribeToRecord: (_date: string, callback: typeof wire.emit) => {
    wire.emit = callback;
    return () => {
      wire.emit = undefined;
    };
  },
}));

const DATE = '2026-10-24';

/** A server day as an older client wrote it: the app prepares it before keeping a copy. */
const serverDay = (): DailyRecord => {
  const record = DataFactory.createMockDailyRecord(DATE, {
    beds: {
      R4: DataFactory.createMockPatient('R4', {
        patientName: 'Paciente sintético',
        pathology: 'Diagnóstico sintético',
      }),
    },
    nursesDayShift: ['Enfermera sintética'],
  });
  delete (record as Partial<DailyRecord>).schemaVersion;
  return record;
};

const asDelivered = (remote: DailyRecord) =>
  docToRecord(structuredClone(remote) as unknown as Record<string, unknown>, DATE);

const storedAfterSubscription = async (remote: DailyRecord) => {
  let stop = () => {};
  await new Promise<void>(resolve => {
    stop = subscribeDetailed(DATE, () => resolve());
    wire.emit!(asDelivered(remote), false, { fromCache: false, hasPendingWrites: false });
  });
  stop();
  return hospitalDB.dailyRecords.get(DATE);
};

const storedAfterPointRead = async () => {
  await getForDateWithMeta(DATE, true);
  return hospitalDB.dailyRecords.get(DATE);
};

beforeEach(async () => {
  setFirestoreEnabled(true);
  localStorage.clear();
  localStorage.setItem('hhr_session_owner_v1', 'user:synthetic-parity');
  await hospitalDB.syncQueue.clear();
  await hospitalDB.dailyRecords.clear();
  wire.remote = null;
});

afterEach(async () => {
  wire.emit = undefined;
  wire.remote = null;
  await hospitalDB.syncQueue.clear();
  await hospitalDB.dailyRecords.clear();
  localStorage.clear();
  vi.restoreAllMocks();
});

it('keeps the same copy of a server day whether it arrives by the listener or by a point read', async () => {
  wire.remote = serverDay();
  const byPointRead = await storedAfterPointRead();
  await hospitalDB.dailyRecords.clear();
  const bySubscription = await storedAfterSubscription(serverDay());

  expect(byPointRead).toBeDefined();
  expect(bySubscription).toEqual(byPointRead);
  // Kept as the server has it: the next edit's base values are the server's own (SAVE-02).
  expect(byPointRead).toEqual(migrations.migrateLegacyData(asDelivered(serverDay()), DATE));
});

it('a point read after the listener finds the copy already current and writes nothing', async () => {
  wire.remote = serverDay();
  await storedAfterSubscription(serverDay());
  const put = vi.spyOn(hospitalDB.dailyRecords, 'bulkPut');

  await storedAfterPointRead();

  expect(put).not.toHaveBeenCalled();
});

it('does not migrate the local base again when a confirmed server day wins', async () => {
  wire.remote = serverDay();
  const migrate = vi.spyOn(migrations, 'migrateLegacyDataWithReport');
  const first = await getForDateWithMeta(DATE);
  const cold = migrate.mock.calls.length;
  migrate.mockClear();
  const second = await getForDateWithMeta(DATE);
  expect(second.serverConfirmed).toBe(true);
  expect(second.record).toEqual(first.record);
  expect(migrate.mock.calls.length).toBe(cold);
});
