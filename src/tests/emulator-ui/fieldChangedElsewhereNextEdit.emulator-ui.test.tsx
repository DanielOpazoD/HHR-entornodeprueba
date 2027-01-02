import { setEmulatorFirebaseBinding } from '@/tests/emulator/emulatorFirebaseBinding';
/* @flake-safe: Synthetic census on the current clinical day, which the real rules let nurses write. */
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { ReactNode } from 'react';
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { initializeApp, deleteApp, type App } from 'firebase-admin/app';
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useDailyRecordQuery } from '@/hooks/useDailyRecordQuery';
import { usePatchDailyRecordMutation } from '@/hooks/usePatchDailyRecordMutation';
import {
  getDailyRecordQueryKey,
  setDailyRecordQueryData,
} from '@/hooks/controllers/dailyRecordQueryController';
import { buildClinicalCribPatch } from '@/hooks/controllers/clinicalCribController';
import { bedManagementReducer } from '@/hooks/useBedManagementReducer';
import { usePatientMovementCreationExecutor } from '@/features/census/hooks/usePatientMovementExecutors';
import {
  resolveAddDischargeMovement,
  resolveAddTransferMovement,
} from '@/features/census/controllers/patientMovementCreationController';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { BEDS } from '@/constants/beds';
import { buildConfirmedBedOccupantIdentity } from '@/hooks/controllers/intentionalBedClearController';
import * as authority from '@/services/storage/firestore/dailyRecordAuthorityCallableClient';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { DataFactory } from '@/tests/factories/DataFactory';
import { createDailyRecordWriteAuthorityFunctions } from '@/tests/functions/dailyRecordWriteAuthorityFunctions.test-support';
import { resolveCurrentClinicalDay } from '@/utils/clinicalDayAdmissionUtils';
import {
  clearSessionScopedClientState,
  reconcileAuthorizedSessionOwner,
} from '@/services/session/sessionScopedStorageService';
import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import { FIELD_CHANGED_ELSEWHERE_MESSAGE } from '@/services/storage/syncErrorCatalog';
import type { DailyRecordQueryResult } from '@/services/repositories/contracts/dailyRecordQueries';
import type { DailyRecordWriteResult } from '@/services/repositories/contracts/dailyRecordResults';

/**
 * Online-first conflict behavior when another computer edits the same field or movement:
 * «El campo cambió en otro equipo» blocks the write without enqueueing or overwriting remote state,
 * disjoint fields still save cleanly, a confirmed read recovers the server value, and guarded bed
 * clears / crib creations / movements fail closed when remote state diverged.
 */
vi.unmock('@/application/ports/dailyRecordPort');
vi.unmock('@/services/repositories/dailyRecordRepositoryWriteService');

const h = vi.hoisted(() => ({
  db: undefined as unknown,
}));
vi.mock('firebase/functions', () => ({
  httpsCallable: (_functions: unknown, name: string) => async () => {
    throw new Error(`unexpected callable ${name}`);
  },
}));
setEmulatorFirebaseBinding({
  getDb: () => {
    return h.db;
  },
  getAuth: () => ({
    currentUser: {
      uid: 'synthetic-B',
      email: 'synthetic-B@example.invalid',
      isAnonymous: false,
      getIdTokenResult: async () => ({
        claims: { role: 'nurse_hospital' },
      }),
    },
  }),
});

// The current clinical day (yesterday before rollover).
const date = resolveCurrentClinicalDay();
const dayPath = `hospitals/hanga_roa/dailyRecords/${date}`;
const projectId = 'demo-hhr-field-changed-elsewhere';
const night = 'handoffNovedadesNightShift';
const base = (): DailyRecord =>
  JSON.parse(
    JSON.stringify(
      DataFactory.createMockDailyRecord(date, {
        lastUpdated: new Date(Date.now() - 60_000).toISOString(),
        dateTimestamp: Date.parse(`${date}T00:00:00.000Z`),
        handoffNovedadesDayShift: 'DIA BASE',
        handoffNovedadesNightShift: 'NOCHE BASE',
        activeExtraBeds: [],
        beds: {
          R4: DataFactory.createMockPatient('R4', {
            patientName: 'PACIENTE SINTETICO A',
            rut: '11111111-1',
            clinicalEpisodeId: 'episode-a',
            admissionDate: date,
          }),
        },
      })
    )
  );

let env: RulesTestEnvironment;
let app: App;
let admin: Firestore;
let client: QueryClient;
const server = async () => (await admin.doc(dayPath).get()).data() as DailyRecord;
const shown = () =>
  client.getQueryData<DailyRecordQueryResult>(getDailyRecordQueryKey(date)) as
    DailyRecordQueryResult | undefined;

beforeAll(async () => {
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST!.split(':');
  env = await initializeTestEnvironment({
    projectId,
    firestore: { host, port: Number(port), rules: readFileSync('firestore.rules', 'utf8') },
  });
  app = initializeApp({ projectId }, 'field-changed-elsewhere');
  admin = getFirestore(app);
  admin.settings({ ignoreUndefinedProperties: true });
  h.db = env
    .authenticatedContext('synthetic-B', {
      role: 'nurse_hospital',
      email: 'synthetic-B@example.invalid',
    })
    .firestore();
  setFirestoreEnabled(true);
  const context = () => ({
    auth: { uid: 'synthetic-B', token: { email: 'synthetic-B@example.invalid' } },
  });
  // Only the callable transport is replaced: the shipped handlers run their real transactions.
  const authorityApi = createDailyRecordWriteAuthorityFunctions({
    firestore: admin,
    Timestamp,
    resolveRoleForEmail: async () => 'nurse_hospital',
  });
  vi.spyOn(authority, 'patchDailyRecordWithClinicalAuthorityCallable').mockImplementation(
    async payload => {
      try {
        return await authorityApi.patchDailyRecordWithClinicalAuthoritySantiago.run({
          data: payload,
          ...context(),
        });
      } catch (error) {
        throw authority.normalizeDailyRecordAuthorityError(error);
      }
    }
  );
  vi.spyOn(authority, 'saveDailyRecordWithClinicalAuthorityCallable').mockImplementation(
    async payload => {
      try {
        return await authorityApi.saveDailyRecordWithClinicalAuthoritySantiago.run({
          data: payload,
          ...context(),
        });
      } catch (error) {
        throw authority.normalizeDailyRecordAuthorityError(error);
      }
    }
  );
});
afterEach(async () => {
  client?.clear();
  client?.unmount();
});
afterAll(async () => {
  vi.restoreAllMocks();
  await env?.cleanup();
  await deleteApp(app);
});

/** The census on this computer and its hook, over the server's day (`seed` shapes that day). */
const censusHere = async (seed?: (day: DailyRecord) => void) => {
  await env.clearFirestore();
  await clearSessionScopedClientState('manual');
  await hospitalDB.dailyRecords.clear();
  await hospitalDB.syncQueue.clear();
  await admin.doc('hospitals/hanga_roa/settings/rayenImportPolicy').set({
    schemaVersion: 2,
    mode: 'preview',
    revision: 7,
    clinicalBatchMode: 'enforced',
  });
  // One day, so this computer starts on the server's exact version.
  const day = base();
  seed?.(day);
  await admin.doc(dayPath).set(day);
  await reconcileAuthorizedSessionOwner('user:synthetic-B');
  await hospitalDB.dailyRecords.put(day);
  client = new QueryClient({ defaultOptions: { mutations: { retry: false, gcTime: 0 } } });
  client.mount();
  setDailyRecordQueryData(client, date, day);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <>{children}</>
    </QueryClientProvider>
  );
  const hook = renderHook(
    ({ live }: { live: boolean }) => {
      useDailyRecordQuery(date, false, live ? 'ready' : 'local_only');
      return usePatchDailyRecordMutation(date);
    },
    { wrapper, initialProps: { live: false } }
  );
  const mutate = async (partial: DailyRecordPatch, options?: object) => {
    let payload: { result?: DailyRecordWriteResult } = {};
    await act(async () => {
      payload = (await hook.result.current.mutateAsync({
        date,
        partial,
        options,
      } as never)) as typeof payload;
    });
    return payload.result;
  };
  const edit = (field: 'handoffNovedadesDayShift' | typeof night, value: string) =>
    mutate({ [field]: value } as DailyRecordPatch);
  return { hook, mutate, edit };
};

/** The census on this computer, its hook, and the other computer's text already on the server. */
const conflictOnNight = async () => {
  const { hook, mutate, edit } = await censusHere();
  // The other computer writes first; this screen has not received it yet.
  await admin.doc(dayPath).update({ [night]: 'A1', lastUpdated: Timestamp.now() });
  const first = await edit(night, 'B2');
  expect(first).toMatchObject({
    savedHere: false,
    state: 'not_saved',
    reason: 'blocked',
    concurrencyConflict: true,
    userSafeMessage: FIELD_CHANGED_ELSEWHERE_MESSAGE,
  });
  const second = await edit(night, 'B3');
  expect((await server())[night]).toBe('A1');
  expect(second).toMatchObject({
    savedHere: false,
    state: 'not_saved',
    reason: 'blocked',
    concurrencyConflict: true,
    userSafeMessage: FIELD_CHANGED_ELSEWHERE_MESSAGE,
  });
  expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
  return { hook, mutate, edit };
};

it('meets the other computer’s text again on the next edit after the notice', async () => {
  const { edit, hook } = await conflictOnNight();

  // A field nobody else changed is still saved at once (#1603).
  const day = await edit('handoffNovedadesDayShift', 'B4');
  expect(day?.state).toBe('confirmed');
  expect(await server()).toMatchObject({ handoffNovedadesDayShift: 'B4', [night]: 'A1' });
  expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
  hook.unmount();
}, 60_000);

/** The day as a confirmed server read leaves it on screen: live listener, or that plus a refetch. */
const recover = async (hook: Awaited<ReturnType<typeof conflictOnNight>>['hook'], mode: string) => {
  hook.rerender({ live: true });
  if (mode === 'refetch')
    await act(async () => {
      await client.refetchQueries({ type: 'active' });
    });
  await waitFor(() => expect(shown()?.runtime?.serverConfirmed).toBe(true), { timeout: 10_000 });
};

it.each(['live', 'refetch'] as const)(
  'recovers the server value after a confirmed read and allows subsequent crib creation (%s)',
  async mode => {
    const { edit, mutate, hook } = await conflictOnNight();
    await recover(hook, mode);

    // Online-first: the confirmed read replaces the local screen with the server's value.
    expect(shown()?.record?.[night]).toBe('A1');
    expect(shown()?.record?.lastUpdated).not.toBe(new Date(0).toISOString());

    // A field nobody else changed is saved at once.
    expect((await edit('handoffNovedadesDayShift', 'B6'))?.state).toBe('confirmed');

    // A crib re-reads the server's day before it is created, so it is saved over that version.
    const parent = shown()!.record!.beds.R4;
    await mutate(buildClinicalCribPatch('R4', parent), {
      requireConfirmedRecord: true,
      optimisticRemoteConfirmed: true,
      clinicalCribCreate: {
        bedId: 'R4',
        confirmedLastUpdated: shown()!.record!.lastUpdated,
        confirmedParent: buildConfirmedBedOccupantIdentity(parent),
      },
    });
    expect((await server()).beds.R4.clinicalCrib?.bedId).toBeTruthy();
    expect((await server())[night]).toBe('A1');
    expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
    hook.unmount();
  },
  60_000
);

it('clears the bed («Limpiar») over the confirmed server day after an earlier diagnosis conflict', async () => {
  const { mutate, hook } = await conflictOnNight();
  await admin.doc(dayPath).update({ 'beds.R4.pathology': 'A4', lastUpdated: Timestamp.now() });
  const conflict = await mutate({ 'beds.R4.pathology': 'B4' } as DailyRecordPatch);
  expect(conflict).toMatchObject({
    savedHere: false,
    state: 'not_saved',
    reason: 'blocked',
    concurrencyConflict: true,
  });
  await recover(hook, 'refetch');

  const record = shown()!.record!;
  const clear = await mutate(
    bedManagementReducer(record, { type: 'CLEAR_PATIENT', bedId: 'R4' }) as DailyRecordPatch,
    {
      requireConfirmedRecord: true,
      optimisticRemoteConfirmed: true,
      intentionalBedClear: {
        bedId: 'R4',
        confirmedLastUpdated: record.lastUpdated,
        confirmedOccupant: buildConfirmedBedOccupantIdentity(record.beds.R4),
      },
    }
  );
  expect(clear?.state).toBe('confirmed');
  expect((await server()).beds.R4).toMatchObject({ rut: '', pathology: '' });
  expect((await server())[night]).toBe('A1');
  expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
  hook.unmount();
}, 60_000);

type Movement = 'discharge' | 'transfer';
/** «Dar de alta» or «Traslado» on the census row: its controllers and the census's movement executor. */
const moveOut = async (
  mutate: Awaited<ReturnType<typeof censusHere>>['mutate'],
  kind: Movement
) => {
  const record = shown()!.record!;
  const resolution =
    kind === 'discharge'
      ? resolveAddDischargeMovement({
          record,
          bedId: 'R4',
          payload: {
            status: 'Vivo',
            type: 'Domicilio (Habitual)',
            time: '10:00',
            dischargeTarget: 'both',
          },
          bedsCatalog: BEDS,
          createEmptyPatient,
        })
      : resolveAddTransferMovement({
          record,
          bedId: 'R4',
          payload: {
            evacuationMethod: 'Avión comercial',
            receivingCenter: 'Hospital Salvador',
            receivingCenterOther: '',
            transferEscort: '',
            time: '10:00',
          },
          bedsCatalog: BEDS,
          createEmptyPatient,
        });
  const outcomes: unknown[] = [];
  const executor = renderHook(() =>
    usePatientMovementCreationExecutor({
      saveAndUpdate: async () => {
        throw new Error('the census saves a movement as a patch');
      },
      notifyCreationError: code => outcomes.push(code),
      patchRecord: async patch => {
        outcomes.push(await mutate(patch));
      },
    })
  );
  await act(async () => {
    // Each kind with its own resolution, as usePatientDischarges and usePatientTransfers call it.
    await executor.result.current({
      kind,
      bedId: 'R4',
      baseRecord: record,
      resolution: resolution as Parameters<typeof executor.result.current>[0]['resolution'],
    });
  });
  executor.unmount();
  return outcomes as (DailyRecordWriteResult | undefined)[];
};
const listOf = (kind: Movement) => (kind === 'discharge' ? 'discharges' : 'transfers');
const movedOut = (record: DailyRecord | undefined, kind: Movement) =>
  ((record?.[listOf(kind)] ?? []) as { patientName: string; deleted?: boolean }[])
    .filter(item => !item.deleted)
    .map(item => item.patientName);

// ID-01: the bed on the server holds another patient; the movement written here for the first one
// never empties it.
it('«Dar de alta» never empties a bed that now holds another patient', async () => {
  const { mutate, hook } = await censusHere();
  await admin.doc(dayPath).update({
    'beds.R4.rut': '12345678-5',
    'beds.R4.patientName': 'PACIENTE SINTETICO C',
    'beds.R4.clinicalEpisodeId': 'episode-c',
    lastUpdated: Timestamp.now(),
  });
  const [result] = await moveOut(mutate, 'discharge');

  expect(result).toMatchObject({
    savedHere: false,
    state: 'not_saved',
    reason: 'blocked',
    concurrencyConflict: true,
  });
  expect((await server()).beds.R4).toMatchObject({
    rut: '12345678-5',
    clinicalEpisodeId: 'episode-c',
  });
  expect(movedOut(await server(), 'discharge')).toEqual([]);
  expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
  hook.unmount();
}, 60_000);

/** An earlier movement of another patient, already on the day at 08:00. */
const earlierMovement = (kind: Movement) => (day: DailyRecord) => {
  const fields = {
    id: 'earlier',
    patientName: 'PACIENTE SINTETICO B',
    rut: '10000013-K',
    bedId: 'R5',
    time: '08:00',
  };
  if (kind === 'discharge') day.discharges = [DataFactory.createMockDischarge(fields)];
  else day.transfers = [DataFactory.createMockTransfer(fields)];
};
const earlierTime = async (kind: Movement) =>
  ((await server())[listOf(kind)] as { id: string; time: string }[]).find(
    item => item.id === 'earlier'
  )?.time;
/** Another computer corrects the earlier movement's time and writes the text first. */
const correctEarlierElsewhere = async (kind: Movement) => {
  const list = (await server())[listOf(kind)] as { id: string }[];
  await admin.doc(dayPath).update({
    [listOf(kind)]: list.map(item => (item.id === 'earlier' ? { ...item, time: '09:30' } : item)),
    [night]: 'A1',
    lastUpdated: Timestamp.now(),
  });
};

// Both computers changed the same earlier movement to different times: nothing of this write is
// published (SAVE-02, SAVE-03).
it.each(['discharge', 'transfer'] as const)(
  'blocks the whole write when both computers changed the same earlier «%s»',
  async kind => {
    const { mutate, hook } = await censusHere(earlierMovement(kind));
    const list = shown()!.record![listOf(kind)] as { id: string }[];
    await correctEarlierElsewhere(kind);
    const result = await mutate({
      [listOf(kind)]: list.map(item => ({ ...item, time: '10:15' })),
      [night]: 'B2',
    } as DailyRecordPatch);

    expect(result).toMatchObject({
      savedHere: false,
      state: 'not_saved',
      reason: 'blocked',
      concurrencyConflict: true,
    });
    expect(await earlierTime(kind)).toBe('09:30');
    expect((await server())[night]).toBe('A1');
    expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
    hook.unmount();
  },
  60_000
);

// The crib travels in its mother's bed, which is compared whole: another computer's edit of the
// newborn blocks the whole discharge without clearing it (ID-01).
it('blocks «Dar de alta» of mother and newborn when another computer changed the newborn', async () => {
  const { mutate, hook } = await censusHere(day => {
    day.beds.R4 = {
      ...day.beds.R4,
      hasCompanionCrib: true,
      clinicalCrib: DataFactory.createMockPatient('R4', {
        patientName: 'RN SINTETICO A',
        rut: '12345678-5',
        clinicalEpisodeId: 'episode-rn',
        admissionDate: date,
      }),
    };
  });
  await admin.doc(dayPath).update({
    'beds.R4.clinicalCrib.pathology': 'A6',
    [night]: 'A1',
    lastUpdated: Timestamp.now(),
  });
  const [result] = await moveOut(
    partial => mutate({ ...partial, [night]: 'B2' } as DailyRecordPatch),
    'discharge'
  );

  expect(result).toMatchObject({
    savedHere: false,
    state: 'not_saved',
    reason: 'blocked',
    concurrencyConflict: true,
  });
  const remote = await server();
  expect(remote.beds.R4).toMatchObject({ rut: '11111111-1' });
  expect(remote.beds.R4.clinicalCrib).toMatchObject({ rut: '12345678-5', pathology: 'A6' });
  expect(movedOut(remote, 'discharge')).toEqual([]);
  expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
  hook.unmount();
}, 60_000);

// This computer removed the earlier movement from its list by absence while adding its own and a
// text changed elsewhere: the whole write is blocked without dropping the earlier movement.
it('blocks the whole write when it removes an earlier movement by absence after another edit', async () => {
  const { mutate, hook } = await censusHere(earlierMovement('discharge'));
  await admin.doc(dayPath).update({ [night]: 'A1', lastUpdated: Timestamp.now() });
  const [result] = await moveOut(
    partial =>
      mutate({
        ...partial,
        discharges: (partial.discharges as { id: string }[]).filter(item => item.id !== 'earlier'),
        [night]: 'B2',
      } as DailyRecordPatch),
    'discharge'
  );

  expect(result).toMatchObject({
    savedHere: false,
    state: 'not_saved',
    reason: 'blocked',
    concurrencyConflict: true,
  });
  expect(await earlierTime('discharge')).toBe('08:00');
  expect(movedOut(await server(), 'discharge')).toEqual(['PACIENTE SINTETICO B']);
  expect((await server())[night]).toBe('A1');
  expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
  hook.unmount();
}, 60_000);
