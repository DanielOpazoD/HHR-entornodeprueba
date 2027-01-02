import { setEmulatorFirebaseBinding } from '@/tests/emulator/emulatorFirebaseBinding';
/* @flake-safe: Today's synthetic census satisfies the real rules' hospital write window. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { initializeApp, deleteApp, type App } from 'firebase-admin/app';
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { DataFactory } from '@/tests/factories/DataFactory';
import { getTodayISO } from '@/utils/dateCoreUtils';
import { docToRecord } from '@/services/storage/firestore/firestoreShared';
import { bedManagementReducer } from '@/hooks/useBedManagementReducer';
import { captureAuthoringSession } from '@/services/session/authoringSession';
import { updatePartialDetailed } from '@/services/repositories/dailyRecordRepositoryWriteService';
import type { DailyRecordWriteResult } from '@/services/repositories/contracts/dailyRecordResults';
import {
  presentSyncOutcomeFeedback,
  resolvePatchOutcomeFeedback,
} from '@/hooks/controllers/dailyRecordSyncNotificationController';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import { reconcileAuthorizedSessionOwner } from '@/services/session/sessionScopedStorageService';
import { createDailyRecordWriteAuthorityFunctions } from '@/tests/functions/dailyRecordWriteAuthorityFunctions.test-support';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { PatientStatus } from '@/types/domain/patientClassification';
import { getSyncClientId } from '@/services/storage/sync/syncMutationIdentity';

const { isStillWrittenBy } = createRequire(import.meta.url)(
  '../../../functions/lib/daily-record/dailyRecordFieldWrites.js'
) as {
  isStillWrittenBy: (
    day: unknown,
    values: Record<string, unknown>,
    author: { mutationId?: string; uid?: string; clientId?: string }
  ) => boolean;
};

/**
 * A diagnosis typed in the census cell, saved online-first under the production configuration (the
 * schema-v2 policy with enforced clinical batches, the server fence): with a normal confirmation,
 * when the server saved it but its answer never came back, when the request never reached the
 * server, and under concurrent edits from other writers (SAVE-01, SAVE-03, ID-01). Runs the
 * shipped census reducer, repository write, stale-version rebase, callable client and transport
 * (with its receipt read of the server copy), the shipped authority handler in `functions/lib`
 * with the real admin transaction, the mutation-id generator, and the real rules on the Firestore
 * emulator.
 */

// One SDK per person, bound to the async chain that writes.
const { scope } = await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks');
  return { scope: new AsyncLocalStorage<{ db: unknown; uid: string; role: string }>() };
});
setEmulatorFirebaseBinding({
  getDb: () => {
    return scope.getStore()?.db;
  },
  getAuth: () => ({
    get currentUser() {
      const actor = scope.getStore();
      return actor
        ? {
            uid: actor.uid,
            email: `${actor.uid}@example.invalid`,
            displayName: 'Persona sintética',
            isAnonymous: false,
            getIdTokenResult: async () => ({ claims: { role: actor.role } }),
          }
        : null;
    },
  }),
});
// The shipped retry loop (attempts, `shouldRetry`, `onRetry`) without its 1 + 2 + 4 s waits.
vi.mock('@/services/utils/networkUtils', async importOriginal => {
  const actual = await importOriginal<typeof import('@/services/utils/networkUtils')>();
  return {
    ...actual,
    withRetry: <T>(fn: () => Promise<T>, options: Parameters<typeof actual.withRetry>[1] = {}) =>
      actual.withRetry(fn, { ...options, initialDelay: 0 }),
  };
});

/**
 * The network between this computer and the server.
 * - `requestsLost`: the next callable requests time out before reaching the handler (the
 *   Functions endpoint is unreachable while Firestore reads still work).
 * - `answerLost`: the next request reaches the handler, which commits; its answer never comes
 *   back. The connection then stays down for `downAfterCut` more calls.
 * - `down`: callable requests and the client's Firestore reads fail with `unavailable`.
 * `delivered` records what reached the handler.
 */
const network = vi.hoisted(() => ({
  delivered: [] as { mutationId?: string; diagnosis?: unknown; change?: unknown }[],
  requestsLost: 0,
  answerLost: undefined as undefined | { downAfterCut: number },
  down: 0,
  api: undefined as undefined | Record<string, { run: (request: unknown) => Promise<unknown> }>,
}));
/** Whether this network call fails because the connection is still down. */
const isDown = () => network.down > 0 && network.down-- > 0;
const unavailable = () =>
  Object.assign(new Error('Synthetic network cut'), { code: 'unavailable' });
vi.mock('@/services/firebase-runtime/functionsRuntime', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/firebase-runtime/functionsRuntime')>()),
  defaultFunctionsRuntime: {
    ready: Promise.resolve(),
    getFunctions: async () => ({}),
    getRegionalFunctions: async () => ({}),
  },
}));
vi.mock('firebase/functions', () => ({
  httpsCallable: (_functions: unknown, name: string) => async (payload: unknown) => {
    if (isDown())
      throw Object.assign(new Error('Synthetic network cut'), { code: 'functions/unavailable' });
    if (network.requestsLost > 0) {
      network.requestsLost--;
      throw Object.assign(new Error('Synthetic lost request'), {
        code: 'functions/deadline-exceeded',
      });
    }
    const sent = payload as {
      syncContract?: { mutationId?: string };
      patch?: Record<string, unknown>;
      record?: { beds?: Record<string, { pathology?: unknown }> };
    };
    const uid = scope.getStore()?.uid;
    // Track this computer's (P1's) transport calls; other computers' writes bypass P1's transport.
    if (uid === 'synthetic-P1') {
      network.delivered.push(
        structuredClone({
          mutationId: sent.syncContract?.mutationId,
          diagnosis: sent.patch?.['beds.R1.pathology'] ?? sent.record?.beds?.R1?.pathology,
          change: sent.patch ?? sent.record,
        })
      );
    }
    let data: unknown;
    try {
      data = await network.api?.[name].run({
        data: payload,
        auth: { uid, token: { email: `${uid}@example.invalid` } },
      });
    } catch (error) {
      // What the Functions SDK raises for an HttpsError: the code under the `functions/` prefix.
      const { code, message, details } = error as {
        code?: string;
        message: string;
        details?: unknown;
      };
      throw Object.assign(new Error(message), { code: `functions/${code}`, details });
    }
    if (network.answerLost) {
      network.down = network.answerLost.downAfterCut;
      network.answerLost = undefined;
      throw Object.assign(new Error('Synthetic lost answer'), {
        code: 'functions/deadline-exceeded',
      });
    }
    return { data };
  },
}));
vi.mock('firebase/firestore', async importOriginal => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    // The receipt read after a lost answer.
    getDocFromServer: async (...args: Parameters<typeof actual.getDocFromServer>) => {
      if (isDown()) throw unavailable();
      return actual.getDocFromServer(...args);
    },
    getDoc: async (...args: Parameters<typeof actual.getDoc>) => {
      if (isDown()) throw unavailable();
      return actual.getDoc(...args);
    },
  };
});

const date = getTodayISO();
const dayPath = `hospitals/hanga_roa/dailyRecords/${date}`;
const projectId = 'demo-hhr-diagnosis-authority-confirmation';
const OWNER = 'user:synthetic-P1';
const BASE = 'DIAGNOSTICO BASE';
const DIAGNOSIS = 'NEUMONIA ADQUIRIDA EN LA COMUNIDAD';
const CORRECTED = 'NEUMONIA POR ASPIRACION';
const OTHER = 'INSUFICIENCIA CARDIACA';

const baseRecord = (): DailyRecord =>
  ({
    ...DataFactory.createMockDailyRecord(date, {
      lastUpdated: '2026-01-01T00:00:00.000Z',
      dateTimestamp: Date.parse(`${date}T00:00:00.000Z`),
      activeExtraBeds: [],
      beds: {
        ...DataFactory.createMockDailyRecord(date).beds,
        R1: DataFactory.createMockPatient('R1', {
          patientName: 'ANA SINTETICA',
          rut: '12.345.678-5',
          admissionDate: date,
          clinicalEpisodeId: 'synthetic-episode-R1',
          pathology: BASE,
          age: '40',
        }),
      },
    }),
    meta: { revision: 1 },
  }) as DailyRecord;

/** The notice the census shows for a patch result, as `useDailyRecordSyncQuery` presents it. */
const shownNotice = (result: DailyRecordWriteResult) => {
  const shown: string[] = [];
  presentSyncOutcomeFeedback(resolvePatchOutcomeFeedback(result), 'Actualización', {
    success: () => shown.push('success'),
    warning: () => shown.push('warning'),
    error: () => shown.push('error'),
  });
  return shown;
};

describe('a census diagnosis saved through the production authority', () => {
  let env: RulesTestEnvironment;
  let app: App;
  let admin: Firestore;
  let computer: { db: unknown; uid: string; role: string };
  const asP1 = <T>(action: () => T): T => scope.run(computer, action);
  const readServer = async () => {
    const data = (await admin.doc(dayPath).get()).data();
    if (!data) throw new Error('Synthetic census missing');
    const stamp = data.lastUpdated;
    return docToRecord(
      { ...data, lastUpdated: stamp instanceof Timestamp ? stamp.toDate().toISOString() : stamp },
      date
    );
  };
  const serverDiagnosis = async () => (await readServer()).beds.R1.pathology;
  const cellDiagnosis = async () => (await hospitalDB.dailyRecords.get(date))?.beds.R1.pathology;
  /**
   * What the census does when the person types in the R1 diagnosis cell; `screen` is the day the
   * census shows, by default this computer's stored copy.
   */
  const typeDiagnosis = async (value = DIAGNOSIS, screen?: DailyRecord) => {
    const shown = screen ?? ((await hospitalDB.dailyRecords.get(date)) as DailyRecord);
    const patch = bedManagementReducer(shown, {
      type: 'UPDATE_PATIENT',
      bedId: 'R1',
      field: 'pathology',
      value,
    });
    if (!patch) throw new Error('The census produced no patch');
    return asP1(() =>
      updatePartialDetailed(date, patch, {
        authoringSession: captureAuthoringSession(),
        baseRecord: shown,
      })
    );
  };
  /** Clinical: the person is told «guardado». */
  const expectShownSaved = (result: DailyRecordWriteResult) => {
    expect(result).toMatchObject({ savedHere: true, state: 'confirmed' });
    expect(shownNotice(result)).toEqual(['success']);
  };
  /** Online-first failure: blocked with an error notice, never queued or stored locally unconfirmed. */
  const expectShownBlocked = async (
    result: DailyRecordWriteResult,
    cell: string,
    options: { concurrencyConflict?: boolean } = {}
  ) => {
    expect(result).toMatchObject({
      savedHere: false,
      state: 'not_saved',
      reason: 'blocked',
      ...(options.concurrencyConflict ? { concurrencyConflict: true } : {}),
    });
    expect(shownNotice(result)).toEqual(['error']);
    expect(await cellDiagnosis()).toBe(cell);
    expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
  };
  /**
   * Clinical, once committed: the server holds `diagnosis` at `revision` (one commit per edit on
   * top of the base revision 1: neither written twice nor rolled back), its history holds each
   * earlier version in order, the cell shows it and `syncQueue` stays empty.
   */
  const expectClinicalOutcome = async ({
    diagnosis = DIAGNOSIS,
    history = [BASE],
  }: { diagnosis?: string; history?: string[] } = {}) => {
    expect(await serverDiagnosis()).toBe(diagnosis);
    expect((await admin.doc(dayPath).get()).data()?.meta).toMatchObject({
      revision: history.length + 1,
    });
    const copies = await admin.collection(`${dayPath}/history`).orderBy('__name__').get();
    expect(copies.docs.map(copy => copy.data().beds?.R1?.pathology)).toEqual(history);
    expect(copies.docs.map(copy => copy.data().meta?.revision)).toEqual(
      history.map((_, index) => index + 1)
    );
    expect(await cellDiagnosis()).toBe(diagnosis);
    expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
  };
  /** Transport: the requests that reached the authority handler, and the diagnosis each carried. */
  const expectDelivered = (diagnoses: string[]) =>
    expect(
      network.delivered.map(request => request.diagnosis),
      'transport: requests that reached the server'
    ).toEqual(diagnoses);

  let otherWrites = 0;
  /** Another computer saves `patch` through the same authority handler, with its own identity. */
  const otherComputerSaves = async (patch: Record<string, unknown>) => {
    const stored = (await admin.doc(dayPath).get()).data()!;
    const stamp = stored.lastUpdated;
    await network.api!.patchDailyRecordWithClinicalAuthoritySantiago.run({
      data: {
        date,
        patch,
        expectedLastUpdated:
          stamp instanceof Timestamp ? stamp.toDate().toISOString() : String(stamp),
        mode: 'enforced',
        syncContract: {
          mutationId: `synthetic-P2-mutation-${++otherWrites}`,
          clientId: 'synthetic-P2-client',
          tabId: 'synthetic-P2-tab',
          changedPaths: Object.keys(patch),
          baseRevision: stored.meta?.revision,
        },
      },
      auth: { uid: 'synthetic-P2', token: { email: 'synthetic-P2@example.invalid' } },
    });
  };

  beforeAll(async () => {
    const endpoint = /^(127\.0\.0\.1|localhost):(\d+)$/.exec(
      process.env.FIRESTORE_EMULATOR_HOST ?? ''
    );
    if (!endpoint) throw new Error('A loopback Firestore emulator is required');
    env = await initializeTestEnvironment({
      projectId,
      firestore: {
        host: endpoint[1],
        port: Number(endpoint[2]),
        rules: readFileSync('firestore.rules', 'utf8'),
      },
    });
    app = initializeApp({ projectId }, 'diagnosis-authority-confirmation');
    admin = getFirestore(app);
    admin.settings({ ignoreUndefinedProperties: true });
    network.api = createDailyRecordWriteAuthorityFunctions({
      firestore: admin,
      Timestamp,
      resolveRoleForEmail: async () => 'nurse_hospital',
    });
    computer = {
      uid: 'synthetic-P1',
      role: 'nurse_hospital',
      db: env
        .authenticatedContext('synthetic-P1', {
          email: 'synthetic-P1@example.invalid',
          role: 'nurse_hospital',
        })
        .firestore(),
    };
  }, 120_000);
  beforeEach(async () => {
    Object.assign(network, { delivered: [], requestsLost: 0, answerLost: undefined, down: 0 });
    await env.clearFirestore();
    await admin.doc('hospitals/hanga_roa/settings/rayenImportPolicy').set({
      schemaVersion: 2,
      mode: 'preview',
      revision: 7,
      clinicalBatchMode: 'enforced',
    });
    await admin.doc(dayPath).set(baseRecord());
    // Isolated fake IndexedDB only; never operate on a browser's real store.
    await hospitalDB.dailyRecords.clear();
    await hospitalDB.syncQueue.clear();
    localStorage.clear();
    setFirestoreEnabled(true);
    await asP1(() => reconcileAuthorizedSessionOwner(OWNER));
    await hospitalDB.dailyRecords.put(baseRecord());
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    setFirestoreEnabled(true);
  });
  afterAll(async () => {
    await env?.cleanup();
    await admin?.terminate();
    if (app) await deleteApp(app);
  });

  it('saves the diagnosis and tells the person it is saved', async () => {
    const result = await typeDiagnosis();
    expectShownSaved(result);
    await expectClinicalOutcome();
    expectDelivered([DIAGNOSIS]);
  });

  it('confirms a diagnosis the server saved when its answer was lost', async () => {
    network.answerLost = { downAfterCut: 0 };
    const result = await typeDiagnosis();
    // The receipt read finds this exact change on the server.
    expectShownSaved(result);
    await expectClinicalOutcome();
    // Transport: the receipt confirms it, so nothing is sent again.
    expectDelivered([DIAGNOSIS]);
  });

  it('blocks a diagnosis whose request never reached the server without mutating local state, and saves on retry', async () => {
    // Every request times out on the way while Firestore still answers reads: the receipt read
    // finds the base version, not this change.
    network.requestsLost = Infinity;
    const blocked = await typeDiagnosis();
    await expectShownBlocked(blocked, BASE);
    expect(await serverDiagnosis()).toBe(BASE);
    expectDelivered([]);

    // The endpoint answers again: retrying saves the diagnosis once.
    network.requestsLost = 0;
    const retried = await typeDiagnosis();
    expectShownSaved(retried);
    await expectClinicalOutcome();
    expectDelivered([DIAGNOSIS]);
  });

  it('the server recognises the resend of a diagnosis whose answer and receipt were lost', async () => {
    // Only the receipt read fails; the direct send then repeats the request, which arrives.
    network.answerLost = { downAfterCut: 1 };
    const result = await typeDiagnosis();
    // The server finds this exact change already stored: it answers without writing it again.
    expectShownSaved(result);
    await expectClinicalOutcome();
    // Transport: the repeat reached the server, with the same change under the same identifier.
    expectDelivered([DIAGNOSIS, DIAGNOSIS]);
    const [first, repeat] = network.delivered;
    expect(repeat, 'transport: the repeat is the same change').toEqual(first);
    expect(first.mutationId).toEqual(expect.any(String));
  });

  it('saves a diagnosis and its correction typed one after the other, in order', async () => {
    expectShownSaved(await typeDiagnosis(DIAGNOSIS));
    expectShownSaved(await typeDiagnosis(CORRECTED));
    await expectClinicalOutcome({ diagnosis: CORRECTED, history: [BASE, DIAGNOSIS] });
    // Transport: two changes, each under its own identifier.
    expectDelivered([DIAGNOSIS, CORRECTED]);
    const [first, correction] = network.delivered;
    expect(correction.mutationId, 'transport: the correction is a new change').not.toBe(
      first.mutationId
    );
  });

  it('blocks a diagnosis when another computer changed that diagnosis in between', async () => {
    await otherComputerSaves({ 'beds.R1.pathology': OTHER });
    const result = await typeDiagnosis(DIAGNOSIS);
    await expectShownBlocked(result, BASE, { concurrencyConflict: true });
    expect(await serverDiagnosis()).toBe(OTHER);
    expect((await admin.doc(dayPath).get()).data()?.meta?.revision).toBe(2);
  });

  it('does not take the edit a CUDYR adjustment inherited as the writer of the category', async () => {
    const path = 'beds.R1.evaluationScores.cudyr';
    await admin
      .doc(dayPath)
      .update({ [path]: { category: 'C1', recordedDate: date, source: 'synthetic' } });
    await otherComputerSaves({ 'beds.R1.status': 'Grave' });
    const inherited = (await admin.doc(dayPath).get()).data()!.meta.lastMutationId as string;
    const { createAdminCudyrResultFunctions } = createRequire(import.meta.url)(
      '../../../functions/lib/cudyr/adminCudyrResultFunctions.js'
    );
    await createAdminCudyrResultFunctions({
      firestore: admin,
      Timestamp,
      resolveRoleForEmail: async () => 'admin',
    }).setAdminCudyrResultSantiago.run({
      data: {
        date,
        expectedLastUpdated: (await readServer()).lastUpdated,
        clinicalEpisodeId: 'synthetic-episode-R1',
        bedId: 'R1',
        category: 'B1',
      },
      auth: { uid: 'synthetic-admin', token: { email: 'admin@example.invalid' } },
    });
    const credited = async () => {
      const data = (await admin.doc(dayPath).get()).data()!;
      return isStillWrittenBy(
        data,
        { [path]: data.beds.R1.evaluationScores.cudyr },
        { mutationId: inherited, uid: 'synthetic-P2', clientId: 'synthetic-P2-client' }
      );
    };
    // The adjustment keeps the status save's identifier as the day's last edit.
    expect((await admin.doc(dayPath).get()).data()!.meta.lastMutationId).toBe(inherited);
    expect(await credited()).toBe(false);
    await otherComputerSaves({ 'beds.R1.status': 'Estable' });
    expect(await credited()).toBe(false);
  });

  it('rebases and publishes a diagnosis after another computer changed another field of the bed', async () => {
    await otherComputerSaves({ 'beds.R1.status': 'Grave' });
    const result = await typeDiagnosis(DIAGNOSIS);
    expectShownSaved(result);
    const stored = await readServer();
    expect(stored.beds.R1).toMatchObject({ pathology: DIAGNOSIS, status: 'Grave' });
    expect((await admin.doc(dayPath).get()).data()?.meta?.revision).toBe(3);
    expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
  });

  it.each(['a whole-day save', 'a Rayen batch', 'another tab’s save of another bed'])(
    'rebases and publishes a diagnosis after %s',
    async writer => {
      const day = baseRecord();
      day.beds.R2 = DataFactory.createMockPatient('R2', {
        patientName: 'DOS SINTETICO',
        rut: '11.111.111-1',
        admissionDate: date,
        clinicalEpisodeId: 'synthetic-episode-R2',
        pathology: 'FRACTURA DE CADERA',
        age: '70',
      });
      // The applied run a Rayen batch belongs to, under the policy set up for every case.
      const history: unknown = [
        {
          id: 'synthetic-run',
          sourceDate: date,
          startedAt: new Date().toISOString(),
          status: 'applied',
          by: 'Persona sintética',
          policy: {
            schemaVersion: 2,
            mode: 'preview',
            clinicalBatchMode: 'enforced',
            revision: 7,
          },
        },
      ];
      Object.assign(day, { rayenSyncHistory: history });
      await admin.doc(dayPath).set(day);
      await hospitalDB.dailyRecords.put(day);
      const P2 = {
        auth: { uid: 'synthetic-P2', token: { email: 'synthetic-P2@example.invalid' } },
      };
      if (writer === 'a whole-day save') {
        const record = await readServer();
        record.beds.R2.status = PatientStatus.GRAVE;
        await network.api!.saveDailyRecordWithClinicalAuthoritySantiago.run({
          data: {
            date,
            record,
            expectedLastUpdated: day.lastUpdated,
            mode: 'enforced',
            syncContract: {
              baseRevision: 1,
              mutationId: 'synthetic-P2-full',
              changedPaths: ['*'],
            },
          },
          ...P2,
        });
      } else if (writer === 'a Rayen batch') {
        const { createRayenClinicalEnrichmentFunctions } = createRequire(import.meta.url)(
          '../../../functions/lib/rayen/rayenClinicalEnrichmentFunctions.js'
        );
        await createRayenClinicalEnrichmentFunctions({
          firestore: admin,
          Timestamp,
          resolveRoleForEmail: async () => 'nurse_hospital',
        }).applyRayenClinicalEnrichmentBatchSantiago.run({
          data: {
            date,
            authorityDate: date,
            runId: 'synthetic-run',
            mutationId: 'synthetic-P2-batch',
            fieldContractVersion: 2,
            expectedLastUpdated: day.lastUpdated,
            baseRevision: 1,
            clientRuntimeContractVersion: 3,
            mode: 'enforced',
            patches: [
              {
                bedId: 'R1',
                clinicalEpisodeId: 'synthetic-episode-R1',
                fields: { evaluationScores: { braden: { total: 17 } } },
              },
            ],
          },
          ...P2,
        });
      } else {
        // The same computer and person, another tab.
        await network.api!.patchDailyRecordWithClinicalAuthoritySantiago.run({
          data: {
            date,
            patch: { 'beds.R2.pathology': OTHER },
            expectedLastUpdated: day.lastUpdated,
            mode: 'enforced',
            syncContract: {
              baseRevision: 1,
              mutationId: 'synthetic-P1-other-tab',
              clientId: getSyncClientId(),
              tabId: 'synthetic-other-tab',
              changedPaths: ['beds.R2.pathology'],
            },
          },
          auth: { uid: computer.uid, token: { email: `${computer.uid}@example.invalid` } },
        });
      }
      expect((await admin.doc(dayPath).get()).data()?.meta?.revision).toBe(2);
      const result = await typeDiagnosis(DIAGNOSIS, day);
      expectShownSaved(result);
      const stored = await readServer();
      expect(stored.beds.R1.pathology).toBe(DIAGNOSIS);
      if (writer === 'a whole-day save') expect(stored.beds.R2.status).toBe('Grave');
      if (writer === 'a Rayen batch')
        expect(stored.beds.R1.evaluationScores?.braden?.total).toBe(17);
      if (writer === 'another tab’s save of another bed')
        expect(stored.beds.R2.pathology).toBe(OTHER);
      expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
    }
  );

  it('never writes a diagnosis over another patient now in the bed', async () => {
    const BETO = {
      ...DataFactory.createMockPatient('R1', {
        patientName: 'BETO SINTETICO',
        rut: '11.111.111-1',
        admissionDate: date,
        clinicalEpisodeId: 'synthetic-episode-R1-next',
        // The same text as the first patient's base: only the episode tells them apart.
        pathology: BASE,
        age: '61',
      }),
    };
    const stamp = Timestamp.now();
    await admin.doc(dayPath).update({
      'beds.R1': BETO,
      lastUpdated: stamp,
      'meta.revision': 2,
      'meta.lastMutationId': 'synthetic-P2-admission',
      'meta.lastChangedPaths': ['beds.R1'],
      'meta.updatedAt': stamp,
    });

    const result = await typeDiagnosis(DIAGNOSIS);
    await expectShownBlocked(result, BASE, { concurrencyConflict: true });
    const stored = await readServer();
    expect(stored.beds.R1).toMatchObject({ rut: BETO.rut, pathology: BASE });
    expect((await admin.doc(dayPath).get()).data()?.meta?.revision).toBe(2);
  });
});
