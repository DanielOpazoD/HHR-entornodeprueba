// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { A, B, clone, day, harnessState, installOnlineDayHarness } from './dayRecordDaySupport';
import * as firebase from 'firebase/firestore';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { captureAuthoringSession } from '@/services/session/authoringSession';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { DAILY_RECORD_STORE_CHANGED_EVENT } from '@/services/storage/indexeddb/indexedDbRecordEvents';
import * as authority from '@/services/storage/firestore/dailyRecordAuthorityCallableClient';
import { resolveBlockingFieldShrinkages } from '@/services/repositories/dailyRecordFieldShrinkageGuard';
import { prepareDailyRecordForPersistence } from '@/services/repositories/dailyRecordPersistencePreparation';
import { runRemoteSaveIntegrityCheck } from '@/services/repositories/dailyRecordRemoteWriteController';
import { adoptAuthoritativeRecord } from '@/services/repositories/dailyRecordRepositoryAdoptionService';
import { getForDateWithMeta } from '@/services/repositories/dailyRecordRepositoryReadService';
import { subscribeDetailed } from '@/services/repositories/dailyRecordRepositorySyncService';
import {
  saveDetailed,
  updatePartialDetailed,
} from '@/services/repositories/dailyRecordRepositoryWriteService';
import { migrateLegacyData } from '@/services/repositories/dataMigration';
import { syncRecordsRange } from '@/services/repositories/recordQueryService';
import { hydrateRangeRecords } from '@/features/admin/services/dataMaintenanceSupport';
import { importDataJSONDetailed } from '@/services/exporters/exportImportJson';
import {
  createDailyRecordQueryOptions,
  createDailyRecordSubscription,
  getDailyRecordQueryKey,
  setDailyRecordQueryData,
} from '@/hooks/controllers/dailyRecordQueryController';
import {
  clearPendingDailyRecordPatchesForTests,
  PENDING_DAILY_RECORD_PATCH_STORAGE_KEY,
  registerPendingDailyRecordPatch,
} from '@/hooks/controllers/dailyRecordPendingPatchController';
import type {
  DailyRecordQueryResult,
  DailyRecordReadResult,
} from '@/services/repositories/contracts/dailyRecordQueries';

const wire = vi.hoisted(() => ({
  emit: undefined as
    | undefined
    | ((
        record: DailyRecord,
        pending: boolean,
        metadata: { fromCache: boolean; hasPendingWrites: boolean }
      ) => void),
}));
// Only remote delivery is substituted; selectors, publication, outbox and Dexie are real.
vi.mock('@/services/storage/firestore/firestoreRecordQueries', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/storage/firestore/firestoreRecordQueries')>()),
  getRecordsRangeFromFirestore: async () => [clone(harnessState().remote)],
  subscribeToRecord: (_date: string, callback: typeof wire.emit) => {
    wire.emit = callback;
    return () => {
      wire.emit = undefined;
    };
  },
}));

const DATE = '2026-10-24';
const Q = 'Diagnóstico optimista sintético';
const paths = ['puntual', 'suscripción', 'rango', 'mantenimiento', 'JSON'] as const;
type Path = (typeof paths)[number];
type ReadPath = Path | 'E' | 'A';
const situations = [
  'optimista',
  'local nueva',
  'otro paciente',
  'otro episodio',
  'limpia',
] as const;
type Situation = (typeof situations)[number];
const h = harnessState();
let client: QueryClient;
const note = (record: DailyRecord | null | undefined) =>
  record?.beds.R4.medicalHandoffEntries?.[0]?.note;

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem(SESSION_OWNER_KEY, 'user:synthetic-admission');
  setSessionGeneration('user:synthetic-admission', 'user:synthetic-admission');
  clearPendingDailyRecordPatchesForTests();
  await hospitalDB.syncQueue.clear();
  await hospitalDB.dailyRecords.clear();
  h.remote = null;
  h.offline = false;
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
  installOnlineDayHarness();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(async () => {
  client.clear();
  wire.emit = undefined;
  clearPendingDailyRecordPatchesForTests();
  await hospitalDB.syncQueue.clear();
  await hospitalDB.dailyRecords.clear();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

async function prepare(situation: Situation) {
  const base = day(DATE, {
    R4: A('R4', { pathology: 'Diagnóstico base', clinicalEpisodeId: 'ep_admission_a' }),
  });
  base.nursesDayShift = ['Local sintética'];
  await hospitalDB.dailyRecords.put(base);
  h.remote = clone(base);
  if (situation === 'optimista' || situation === 'otro paciente' || situation === 'otro episodio') {
    registerPendingDailyRecordPatch(DATE, { 'beds.R4.pathology': Q });
  }
  if (situation === 'local nueva') {
    await hospitalDB.dailyRecords.put({ ...base, lastUpdated: '2026-10-24T14:00:00.000Z' });
  }
  const remote: DailyRecord = {
    ...clone(base),
    nursesDayShift: ['Remota sintética'],
    lastUpdated: '2026-10-24T11:00:00.000Z',
  };
  if (situation === 'otro paciente') remote.beds.R4 = B();
  if (situation === 'otro episodio')
    remote.beds.R4 = A('R4', {
      clinicalEpisodeId: 'ep_admission_reentry',
      admissionDate: '2026-10-23',
      pathology: 'Nuevo episodio',
    });
  h.remote = remote;
  const local = await hospitalDB.dailyRecords.get(DATE);
  if (!local) throw new Error('Missing synthetic local row');
  setDailyRecordQueryData(client, DATE, local);
  return { local, remote, tasks: await hospitalDB.syncQueue.toArray() };
}

async function read(path: ReadPath, remote: DailyRecord): Promise<DailyRecord | null | undefined> {
  if (path === 'E') return (await getForDateWithMeta(DATE, true))?.record;
  if (path === 'A') return adoptAuthoritativeRecord(remote);
  if (path === 'puntual') {
    return (
      await client.fetchQuery(createDailyRecordQueryOptions({ getForDateWithMeta }, DATE, client))
    ).record;
  }
  if (path === 'suscripción') {
    let stop = () => {};
    try {
      await new Promise<void>((resolve, reject) => {
        stop = createDailyRecordSubscription(
          {
            getForDateWithMeta,
            subscribeDetailed: (date, listener, failure) =>
              subscribeDetailed(
                date,
                result => {
                  listener(result);
                  resolve();
                },
                result => {
                  failure?.(result);
                  reject(new Error('Synthetic subscription failed'));
                }
              ),
          },
          DATE,
          client
        );
        if (!wire.emit) throw new Error('Missing remote listener');
        wire.emit(clone(remote), false, { fromCache: false, hasPendingWrites: false });
      });
      return client.getQueryData<DailyRecordQueryResult>(getDailyRecordQueryKey(DATE))?.record;
    } finally {
      stop();
    }
  }
  if (path === 'rango') return (await syncRecordsRange(DATE, DATE))[0];
  if (path === 'mantenimiento') return (await hydrateRangeRecords(DATE, DATE))[0];
  const result = await importDataJSONDetailed(
    new File([JSON.stringify({ [DATE]: remote })], 'synthetic.json', { type: 'application/json' })
  );
  expect(result).toEqual({
    success: true,
    outcome: 'clean',
    importedCount: 1,
    repairedCount: 0,
    skippedEntries: [],
  });
  return undefined; // Import returns counts, not a record or remote confirmation.
}

// Compare clinical content across schema/default normalization at the public read boundary.
const observed = (record: DailyRecord | null | undefined) =>
  record && {
    date: record.date,
    lastUpdated: record.lastUpdated,
    nurses: record.nursesDayShift,
    patient: record.beds.R4.patientName,
    rut: record.beds.R4.rut,
    episode: record.beds.R4.clinicalEpisodeId,
    pathology: record.beds.R4.pathology,
    note: note(record),
    transfers: record.transfers,
    discharges: record.discharges,
  };

for (const path of paths) {
  describe(`admisión ${path}: copia local / llamador / cola intacta`, () => {
    for (const situation of situations) {
      // Design step 3 fixes point Q publication.
      const optimisticPointRead = situation === 'optimista' && path === 'puntual';
      if (optimisticPointRead) {
        it(`${situation}: entrega base remota sin retirar cola ni parche (invariantes del defecto)`, async () => {
          const { remote, tasks } = await prepare(situation);
          const patchBefore = localStorage.getItem(PENDING_DAILY_RECORD_PATCH_STORAGE_KEY);
          const returned = await read(path, remote);
          expect(await hospitalDB.syncQueue.toArray()).toEqual(tasks);
          expect(localStorage.getItem(PENDING_DAILY_RECORD_PATCH_STORAGE_KEY)).toBe(patchBefore);
          expect((await hospitalDB.dailyRecords.get(DATE))?.nursesDayShift).toEqual(
            remote.nursesDayShift
          );
          expect(returned?.nursesDayShift).toEqual(remote.nursesDayShift);
          if (situation === 'optimista')
            expect((await hospitalDB.dailyRecords.get(DATE))?.beds.R4.pathology).toBe(
              remote.beds.R4.pathology
            );
        });
      }
      const outcome =
        path === 'JSON'
          ? 'respaldo en línea por autoridad; sin cola diaria'
          : situation === 'local nueva'
            ? 'remoto en fila y retorno'
            : situation === 'optimista'
              ? `base durable; ${path === 'puntual' || path === 'suscripción' ? 'Q' : 'base'} para llamador`
              : 'identidad y base remotas en fila y retorno';
      it(`${situation}: ${outcome}; cola intacta`, async () => {
        const { remote, tasks } = await prepare(situation);
        const patchBefore = localStorage.getItem(PENDING_DAILY_RECORD_PATCH_STORAGE_KEY);
        const returned = await read(path, remote);
        const stored = await hospitalDB.dailyRecords.get(DATE);
        if (path === 'JSON') {
          expect(returned).toBeUndefined();
          expect(observed(stored)).toEqual(observed(remote));
          expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
          return;
        }
        expect(await hospitalDB.syncQueue.toArray()).toEqual(tasks);
        if (situation === 'optimista')
          expect(localStorage.getItem(PENDING_DAILY_RECORD_PATCH_STORAGE_KEY)).toBe(patchBefore);
        if (situation === 'local nueva') {
          expect(observed(stored)).toEqual(observed(remote));
          expect(observed(returned)).toEqual(observed(remote));
          return;
        }
        expect(observed(stored)).toEqual(observed(remote));
        if (situation === 'optimista') {
          const projected = clone(remote);
          projected.beds.R4.pathology = Q;
          expect(observed(returned)).toEqual(
            observed(path === 'puntual' || path === 'suscripción' ? projected : remote)
          );
          return;
        }
        expect(observed(returned)).toEqual(observed(remote));
        if (situation === 'otro paciente' || situation === 'otro episodio') {
          expect(returned?.beds.R4.pathology).not.toBe(Q);
        }
      });
    }
  });
}

describe('transporte, estabilidad, CAS y retención en admisión remota', () => {
  for (const path of ['suscripción', 'E', 'rango', 'mantenimiento'] as const) {
    it(`stable empty ${path}`, async () => {
      const { remote } = await prepare('limpia');
      await hospitalDB.dailyRecords.clear();
      const put = vi.spyOn(hospitalDB.dailyRecords, 'put');
      const bulk = vi.spyOn(hospitalDB.dailyRecords, 'bulkPut');
      const ev = vi.fn();
      window.addEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, ev);
      const writes: number[] = [];
      const events: number[] = [];
      try {
        for (let i = 0; i < 5; i++) {
          put.mockClear();
          bulk.mockClear();
          ev.mockClear();
          await read(path, remote);
          writes.push(put.mock.calls.length + bulk.mock.calls.length);
          events.push(ev.mock.calls.length);
        }
      } finally {
        window.removeEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, ev);
      }
      expect(writes).toEqual([1, 0, 0, 0, 0]);
    });
  }

  for (const first of ['suscripción', 'E'] as const) {
    for (const second of ['puntual', 'E'] as const) {
      it(`sequential CAS ${first} then ${second}`, async () => {
        const { remote } = await prepare('limpia');
        await read(first, remote);
        const result =
          second === 'E' ? await getForDateWithMeta(DATE, true) : await getForDateWithMeta(DATE);
        expect(result?.serverConfirmed).toBe(true);
      });
    }
  }

  for (const delayed of ['puntual', 'E'] as const) {
    it(`inflight CAS ${delayed} with S`, async () => {
      let { remote } = await prepare('limpia');
      remote = prepareDailyRecordForPersistence(migrateLegacyData(remote, DATE), DATE);
      delete remote.rayenSyncHistory;
      delete remote.rayenBedCollisionResolutions;
      h.remote = remote;
      await hospitalDB.dailyRecords.clear();
      let release!: () => void;
      let started = false;
      const gate = new Promise<void>(r => (release = r));
      const baseGetDoc = vi.mocked(firebase.getDoc).getMockImplementation()!;
      vi.mocked(firebase.getDoc).mockImplementationOnce(async (...args) => {
        started = true;
        await gate;
        return baseGetDoc(...args);
      });
      const pending = delayed === 'E' ? getForDateWithMeta(DATE, true) : getForDateWithMeta(DATE);
      await vi.waitFor(() => expect(started).toBe(true));
      await read('suscripción', remote);
      release();
      const result = await pending;
      expect(result?.serverConfirmed).toBe(false);
      expect(result?.record).toEqual(await hospitalDB.dailyRecords.get(DATE));
    });
  }

  for (const path of ['suscripción', 'E', 'rango', 'mantenimiento'] as const) {
    it(`patch after ${path}`, async () => {
      const { remote } = await prepare('limpia');
      await read(path, remote);
      const base = (await hospitalDB.dailyRecords.get(DATE))!;
      const result = await updatePartialDetailed(
        DATE,
        { 'beds.R4.pathology': 'Diagnóstico editado sintético' },
        { authoringSession: captureAuthoringSession(), baseRecord: base }
      );
      expect(result.savedHere).toBe(true);
      expect(result.state).toBe('confirmed');
      expect((await hospitalDB.dailyRecords.get(DATE))?.beds.R4.pathology).toBe(
        'Diagnóstico editado sintético'
      );
      expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
    });
  }

  for (const path of ['suscripción', 'E', 'rango', 'mantenimiento'] as const) {
    it(`metadata ${path}`, async () => {
      const { remote } = await prepare('limpia');
      Object.assign(remote, {
        clinicalDerivedLayout: { version: 1, generation: 'synthetic-generation' },
        meta: { revision: 17 },
        schemaVersion: 1,
      });
      h.remote = remote;
      await hospitalDB.dailyRecords.clear();
      await read(path, remote);
      const row = await hospitalDB.dailyRecords.get(DATE);
      for (const key of [
        'clinicalDerivedLayout',
        'meta',
        'lastUpdated',
        'schemaVersion',
      ] as const) {
        expect(row).toHaveProperty(key, Reflect.get(remote, key));
      }
    });
  }

  for (const available of [true, false]) {
    it(`null E available ${available}`, async () => {
      await prepare('limpia');
      h.remote = null;
      h.offline = false;
      if (!available) {
        vi.mocked(firebase.getDoc).mockRejectedValueOnce(new Error('Synthetic unavailable'));
      }
      const put = vi.spyOn(hospitalDB.dailyRecords, 'put');
      const bulk = vi.spyOn(hospitalDB.dailyRecords, 'bulkPut');
      const result = await getForDateWithMeta(DATE, true);
      expect(result?.record).toEqual(await hospitalDB.dailyRecords.get(DATE));
      expect(put.mock.calls.length + bulk.mock.calls.length).toBe(0);
    });
  }

  for (const path of ['suscripción', 'E'] as const) {
    it(`transport after ${path}`, async () => {
      const { remote: raw } = await prepare('limpia');
      await hospitalDB.dailyRecords.clear();
      await read(path, raw);
      const admittedRaw = (await hospitalDB.dailyRecords.get(DATE))!;
      expect(Object.keys(admittedRaw).sort()).toEqual(
        Object.keys(migrateLegacyData(raw, DATE)).sort()
      );
      const remote = prepareDailyRecordForPersistence(migrateLegacyData(raw, DATE), DATE);
      delete remote.rayenSyncHistory;
      delete remote.rayenBedCollisionResolutions;
      h.remote = clone(remote);
      await hospitalDB.dailyRecords.clear();
      await read(path, remote);
      const base = (await hospitalDB.dailyRecords.get(DATE))!;
      await runRemoteSaveIntegrityCheck(DATE, base);
      expect(
        await resolveBlockingFieldShrinkages(DATE, base, { 'beds.R4.pathology': 'Dx' })
      ).toEqual([]);
      const writes: unknown[] = [];
      vi.spyOn(authority, 'saveDailyRecordWithClinicalAuthorityCallable').mockImplementation(
        async ({ record }) => {
          writes.push(clone(record));
          return {
            recordState: { record, lastUpdated: record.lastUpdated, meta: { revision: 1 } },
          } as never;
        }
      );
      const saved = await saveDetailed(base, base.lastUpdated, {
        authoringSession: captureAuthoringSession(),
      });
      expect(saved.savedHere).toBe(true);
      expect(writes).toHaveLength(1);
      expect(
        Object.keys(writes[0] as Record<string, unknown>).filter(key => !(key in remote))
      ).toEqual([]);
      expect(writes[0]).not.toHaveProperty('rayenSyncHistory');
      expect(writes[0]).not.toHaveProperty('rayenBedCollisionResolutions');
      expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
    });
  }

  for (const available of [true, false]) {
    it(`null S available ${available}`, async () => {
      await prepare('limpia');
      h.remote = null;
      const put = vi.spyOn(hospitalDB.dailyRecords, 'put');
      const bulk = vi.spyOn(hospitalDB.dailyRecords, 'bulkPut');
      let result: DailyRecordReadResult | null | undefined;
      const stop = subscribeDetailed(DATE, r => (result = r));
      wire.emit!(null as never, false, { fromCache: !available, hasPendingWrites: false });
      await vi.waitFor(() => expect(result).toBeDefined());
      stop();
      expect(put.mock.calls.length + bulk.mock.calls.length).toBe(0);
    });
  }

  it('inverse E then S', async () => {
    const { remote } = await prepare('limpia');
    await read('E', remote);
    await read('suscripción', remote);
    expect(await hospitalDB.syncQueue.count()).toBe(0);
  });
});
