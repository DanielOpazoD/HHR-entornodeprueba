import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { A, clone, day, harnessState } from './dayRecordOutboxHarness';
import type { DailyRecordReadResult } from '@/services/repositories/contracts/dailyRecordQueries';
import { getForDateWithMeta } from '@/services/repositories/dailyRecordRepositoryReadService';
import { subscribeDetailed } from '@/services/repositories/dailyRecordRepositorySyncService';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import type { DailyRecord } from '@/types/domain/dailyRecord';

const wire = vi.hoisted(() => ({
  emit: undefined as
    | undefined
    | ((
        record: DailyRecord,
        pending: boolean,
        metadata: { fromCache: boolean; hasPendingWrites: boolean }
      ) => void),
}));
vi.mock('@/services/storage/firestore/firestoreRecordQueries', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/storage/firestore/firestoreRecordQueries')>()),
  subscribeToRecord: (_date: string, callback: typeof wire.emit) => {
    wire.emit = callback;
    return () => {
      wire.emit = undefined;
    };
  },
}));

const DATE = '2026-10-24';
const NOTE = 'Nota sintética ya confirmada';
const h = harnessState();
const fields = [
  'handoffNote',
  'handoffNoteDayShift',
  'handoffNoteNightShift',
  'medicalHandoffNote',
] as const;

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('hhr_session_owner_v1', 'user:synthetic-newer-note');
  await hospitalDB.syncQueue.clear();
  await hospitalDB.dailyRecords.clear();
  h.remote = null;
  h.offline = false;
  Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
});

afterEach(async () => {
  await hospitalDB.syncQueue.clear();
  await hospitalDB.dailyRecords.clear();
  localStorage.clear();
  sessionStorage.clear();
  wire.emit = undefined;
  vi.restoreAllMocks();
});

async function read(path: 'S' | 'E', remote: DailyRecord): Promise<DailyRecordReadResult> {
  h.remote = clone(remote);
  if (path === 'E') {
    const result = await getForDateWithMeta(DATE, true);
    if (!result) throw new Error('Missing explicit read');
    return result;
  }
  return new Promise((resolve, reject) => {
    const stop = subscribeDetailed(
      DATE,
      result => {
        stop();
        resolve(result);
      },
      () => reject(new Error('Subscription failed'))
    );
    if (!wire.emit) throw new Error('Missing subscription');
    wire.emit(clone(remote), false, { fromCache: false, hasPendingWrites: false });
  });
}

for (const path of ['S', 'E'] as const) {
  for (const nextNote of ['Texto confirmado posterior', '']) {
    it(`${path} adopts a newer ${nextNote ? 'shorter' : 'empty'} colleague note after ACK`, async () => {
      // This device's notes are confirmed: no task holds the day.
      const confirmed = day(DATE, { R4: A() });
      for (const field of fields) confirmed.beds.R4[field] = NOTE;
      await hospitalDB.dailyRecords.put(confirmed);
      h.remote = clone(confirmed);
      const remote = clone(confirmed);
      remote.lastUpdated = '2026-10-24T16:00:00.000Z';
      for (const field of fields) remote.beds.R4[field] = nextNote;
      const result = await read(path, remote);
      const stored = await hospitalDB.dailyRecords.get(DATE);
      for (const row of [result.record, stored]) {
        for (const field of fields) expect.soft(row?.beds.R4[field]).toBe(nextNote);
      }
      expect(await hospitalDB.syncQueue.count()).toBe(0);
    });
  }
}

for (const path of ['S', 'E'] as const) {
  it(`${path} records an unheld newer row replacement without copying it and repeats without writes or events`, async () => {
    const remote = day(DATE, { R4: A() });
    const local = clone(remote);
    local.lastUpdated = '2026-10-24T23:00:00.000Z';
    local.beds.R4.medicalHandoffNote = 'Única copia sintética local';
    await hospitalDB.settings.clear();
    await hospitalDB.dailyRecords.put(local);
    const result = await read(path, remote);
    expect(result.record?.lastUpdated).toBe(remote.lastUpdated);
    expect(result.record?.beds.R4.medicalHandoffNote).toBe(remote.beds.R4.medicalHandoffNote);
    expect(await hospitalDB.dailyRecords.get(DATE)).toEqual(result.record);
    const copies = await hospitalDB.settings
      .where('id')
      .startsWith('remote-admission-recovery:')
      .toArray();
    expect(copies).toEqual([]);
    const put = vi.spyOn(hospitalDB.dailyRecords, 'bulkPut');
    const second = await read(path, remote);
    expect(second.record).toEqual(result.record);
    expect(put).not.toHaveBeenCalled();
    expect(
      await hospitalDB.settings.where('id').startsWith('remote-admission-recovery:').count()
    ).toBe(0);
  });
}

it('D1 replacement rolls back atomically if the daily write fails', async () => {
  const remote = day(DATE, { R4: A() });
  const local = { ...clone(remote), lastUpdated: '2026-10-24T23:00:00.000Z' };
  await hospitalDB.dailyRecords.put(local);
  vi.spyOn(hospitalDB.dailyRecords, 'bulkPut').mockRejectedValueOnce(
    new Error('Synthetic write failure')
  );
  const { admitRemoteDailyRecords } =
    await import('@/services/repositories/dailyRecordLocalCachePersistence');
  await expect(
    admitRemoteDailyRecords([{ record: remote, remoteRecord: remote }])
  ).rejects.toThrow();
  expect(await hospitalDB.dailyRecords.get(DATE)).toEqual(local);
});

it('D1 reports a batch of replaced days as one event with their count', async () => {
  const telemetry = vi
    .spyOn(
      await import('@/services/observability/operationalTelemetryRecorder'),
      'recordOperationalTelemetry'
    )
    .mockImplementation(() => {});
  const { admitRemoteDailyRecords } =
    await import('@/services/repositories/dailyRecordLocalCachePersistence');
  const remotes = ['2026-10-21', '2026-10-22', '2026-10-23'].map(date => day(date, { R4: A() }));
  await hospitalDB.dailyRecords.bulkPut(
    remotes.map(remote => ({ ...clone(remote), lastUpdated: '2026-10-24T23:00:00.000Z' }))
  );
  await admitRemoteDailyRecords(remotes.map(remote => ({ record: remote, remoteRecord: remote })));
  expect(telemetry).toHaveBeenCalledExactlyOnceWith({
    category: 'indexeddb',
    operation: 'indexeddb_save_records',
    status: 'degraded',
    context: { reason: 'unheld_newer_local_replaced', count: 3 },
  });
});

it('D1 emits one content-free occurrence only for a newer unheld local row after commit', async () => {
  const telemetry = vi.spyOn(
    await import('@/services/observability/operationalTelemetryRecorder'),
    'recordOperationalTelemetry'
  );
  const { admitRemoteDailyRecords } =
    await import('@/services/repositories/dailyRecordLocalCachePersistence');
  const remote = day(DATE, { R4: A() });
  const local = { ...clone(remote), lastUpdated: '2026-10-24T23:00:00.000Z' };
  await hospitalDB.settings.clear();
  await hospitalDB.dailyRecords.put(local);
  const Dexie = (await import('dexie')).default;
  const { parseOperationalTelemetryBody } =
    await import('@/shared/observability/operationalTelemetryIngestPolicy');
  telemetry.mockImplementation(event => {
    if (event.context?.reason === 'unheld_newer_local_replaced') {
      expect(Dexie.currentTransaction).toBeFalsy();
      const parsed = parseOperationalTelemetryBody(
        JSON.stringify({
          source: 'hhr_operational_telemetry',
          event: { ...event, timestamp: '2026-10-24T16:00:00.000Z' },
        })
      );
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.event.operation).toBe('indexeddb_save_records');
        expect(parsed.event.context).toEqual({ reason: 'unheld_newer_local_replaced', count: 1 });
      }
    }
  });
  await admitRemoteDailyRecords([{ record: remote, remoteRecord: remote }]);
  expect(telemetry).toHaveBeenCalledExactlyOnceWith({
    category: 'indexeddb',
    operation: 'indexeddb_save_records',
    status: 'degraded',
    context: { reason: 'unheld_newer_local_replaced', count: 1 },
  });
  expect(await hospitalDB.dailyRecords.get(DATE)).toEqual(remote);
  expect(await hospitalDB.settings.toArray()).toEqual([]);
  telemetry.mockClear();
  for (let i = 0; i < 30; i++) {
    remote.lastUpdated = new Date(Date.parse(remote.lastUpdated) + 60000).toISOString();
    remote.beds.R4.pathology = `Server synthetic ${i}`;
    await admitRemoteDailyRecords([{ record: clone(remote), remoteRecord: clone(remote) }]);
  }
  for (let i = 0; i < 30; i++) {
    remote.lastUpdated = new Date(Date.parse(remote.lastUpdated) + 60000).toISOString();
    await admitRemoteDailyRecords([{ record: clone(remote), remoteRecord: clone(remote) }]);
  }
  await admitRemoteDailyRecords([{ record: remote, remoteRecord: remote }]);
  expect(telemetry).not.toHaveBeenCalled();
  expect(await hospitalDB.settings.toArray()).toEqual([]);
  const { clearSessionDailyRecords } =
    await import('@/services/session/sessionSyncQueuePreservation');
  await clearSessionDailyRecords('user:synthetic-admission');
  hospitalDB.close();
  await hospitalDB.open();
  expect(await hospitalDB.dailyRecords.count()).toBe(0);
  expect(await hospitalDB.settings.toArray()).toEqual([]);
});

for (const path of ['S', 'E'] as const) {
  for (const status of ['FAILED', 'CONFLICT'] as const) {
    it(`${path} leaves a quarantined daily task unchanged when its local copy is absent (${status})`, async () => {
      const remote = day(DATE, { R4: A() });
      const payload = clone(remote);
      payload.beds.R4.pathology = 'Edición sintética pendiente conservada en payload';
      await hospitalDB.syncQueue.add({
        opId: 'synthetic-legacy-orphan',
        type: 'UPDATE_DAILY_RECORD',
        key: `daily:${DATE}`,
        payload,
        status,
        timestamp: 1,
        retryCount: 1,
        ownerKey: 'user:synthetic-newer-note',
      });
      expect(await hospitalDB.dailyRecords.get(DATE)).toBeUndefined();
      const before = await hospitalDB.syncQueue.toArray();
      await read(path, remote);
      const after = await hospitalDB.syncQueue.toArray();
      expect(after).toEqual(before.map(task => ({ ...task, projectionReleased: true })));
    });
  }
}
