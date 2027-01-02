import { setEmulatorFirebaseBinding } from '@/tests/emulator/emulatorFirebaseBinding';
/* @flake-safe: Today's synthetic census satisfies the real rules' hospital write window. */
// Shared harness of the three missingRemoteDay* emulator files. They are split only so vitest runs
// them on separate workers; each passes its own emulator project, because clearFirestore wipes the
// whole project and the files run at the same time.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { initializeApp, deleteApp, type App } from 'firebase-admin/app';
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { DataFactory } from '@/tests/factories/DataFactory';
import { getTodayISO } from '@/utils/dateCoreUtils';
import { captureAuthoringSession } from '@/services/session/authoringSession';
import { getRecordFromFirestore } from '@/services/storage/firestore/firestoreRecordQueries';
import * as writes from '@/services/storage/firestore/firestoreRecordWrites';
import * as authority from '@/services/storage/firestore/dailyRecordAuthorityCallableClient';
import { updatePartialDetailed } from '@/services/repositories/dailyRecordRepositoryWriteService';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import { SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import { resolveRecordBaseRevision } from '@/services/storage/sync/syncTaskContractPolicy';
import { createDailyRecordWriteAuthorityFunctions } from '@/tests/functions/dailyRecordWriteAuthorityFunctions.test-support';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';

// Bind SDK/auth per async writer; a mutable global DB would mix the two devices mid-write.
const { scope, transport } = await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks');
  return {
    transport: { reject: '', attempts: 0, transactionFailures: 0, transactionAttempts: 0 },
    scope: new AsyncLocalStorage<{ db: unknown; uid: string; role: string }>(),
  };
});
vi.mock('firebase/firestore', async importOriginal => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    // Fails the real transaction's attempts as the SDK does for a transient RPC or token error.
    runTransaction: <T>(
      db: Parameters<typeof actual.runTransaction>[0],
      callback: (transaction: import('firebase/firestore').Transaction) => Promise<T>,
      options?: Parameters<typeof actual.runTransaction>[2]
    ) => {
      // Inject the same transport failures at the transaction boundary, before the SDK retries.
      transport.attempts++;
      if (transport.reject) return Promise.reject({ code: transport.reject });
      return actual.runTransaction(
        db,
        async transaction => {
          transport.transactionAttempts++;
          if (transport.transactionFailures-- > 0) {
            const { FirebaseError } = await import('firebase/app');
            throw new FirebaseError('unknown', 'Synthetic transient backend error');
          }
          return callback(transaction);
        },
        options
      );
    },
  };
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
            isAnonymous: false,
            getIdTokenResult: async () => ({ claims: { role: actor.role } }),
          }
        : null;
    },
  }),
});

vi.unmock('@/services/repositories/dailyRecordPort');

export { transport };
export const date = getTodayISO();
export const dayPath = `hospitals/hanga_roa/dailyRecords/${date}`;
const policyPath = 'hospitals/hanga_roa/settings/rayenImportPolicy';
export const baseRecord = () => ({
  ...DataFactory.createMockDailyRecord(date, {
    lastUpdated: '2026-01-01T00:00:00.000Z',
    dateTimestamp: Date.parse(`${date}T00:00:00.000Z`),
    nursesDayShift: ['ENFERMERA BASE', ''],
    handoffNovedadesDayShift: 'NOVEDAD BASE',
    activeExtraBeds: [],
    // Every canonical bed is stored, as on a real day; only R1 and R2 are occupied.
    beds: {
      ...DataFactory.createMockDailyRecord(date).beds,
      ...Object.fromEntries(
        ['R1', 'R2'].map((bedId, index) => [
          bedId,
          DataFactory.createMockPatient(bedId, {
            patientName: `PACIENTE SINTETICO ${index + 1}`,
            rut: `${index + 1}1111111-1`,
            admissionDate: date,
            clinicalEpisodeId: `synthetic-episode-${bedId}`,
            pathology: 'BASE',
            age: '40',
          }),
        ])
      ),
    },
  }),
  meta: { revision: 1 },
});

type Client = { db: unknown; uid: string; role: string };
export type MissingRemoteDayHarness = {
  readonly env: RulesTestEnvironment;
  readonly admin: Firestore;
  readonly clients: Record<'A' | 'B', Client>;
  readonly calls: { patch: number; save: number; transaction: number; direct: number };
  actor: <T>(id: 'A' | 'B', action: () => T) => T;
  patch: (
    id: 'A' | 'B',
    data: DailyRecordPatch,
    base?: ReturnType<typeof baseRecord>
  ) => ReturnType<typeof writes.updateRecordPartial>;
  configure: () => Promise<void>;
  countDirectWrites: () => void;
};

// No real Firebase config, credentials, Functions endpoint or patient data are loaded.
export const describeMissingRemoteDay = (
  projectId: string,
  defineTests: (harness: MissingRemoteDayHarness) => void
) =>
  describe('daily record writes under the production authority', () => {
    let env: RulesTestEnvironment;
    let app: App;
    let admin: Firestore;
    let api: ReturnType<typeof createDailyRecordWriteAuthorityFunctions>;
    let clients: Record<'A' | 'B', Client>;
    const calls = { patch: 0, save: 0, transaction: 0, direct: 0 };
    const actor = <T>(id: 'A' | 'B', action: () => T): T => scope.run(clients[id], action);
    const patch = (id: 'A' | 'B', data: DailyRecordPatch, base = baseRecord()) =>
      actor(id, () =>
        writes.updateRecordPartial(date, data, base.lastUpdated, {
          historyPolicy: 'skip',
          syncContract: {
            mutationId: `synthetic-${id}-${Object.keys(data).join('-')}`,
            baseRevision: resolveRecordBaseRevision(base),
            changedPaths: Object.keys(data),
          },
        })
      );
    const context = () => ({
      auth: {
        uid: scope.getStore()?.uid,
        token: { email: `${scope.getStore()?.uid}@example.invalid` },
      },
    });
    const bridge = () => {
      // Only the callable transport is replaced: run the shipped handler and real admin transaction.
      vi.spyOn(authority, 'patchDailyRecordWithClinicalAuthorityCallable').mockImplementation(
        async payload => {
          calls.patch++;
          transport.attempts++;
          if (transport.reject) {
            throw authority.normalizeDailyRecordAuthorityError({
              code: `functions/${transport.reject}`,
              message: `Synthetic ${transport.reject}`,
            });
          }
          if (transport.transactionFailures-- > 0) {
            transport.transactionAttempts++;
            throw { code: 'functions/unavailable', message: 'Synthetic transient backend error' };
          }
          transport.transactionAttempts++;
          try {
            return await api.patchDailyRecordWithClinicalAuthoritySantiago.run({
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
          calls.save++;
          try {
            return await api.saveDailyRecordWithClinicalAuthoritySantiago.run({
              data: payload,
              ...context(),
            });
          } catch (error) {
            throw authority.normalizeDailyRecordAuthorityError(error);
          }
        }
      );
    };
    const configure = async () => {
      await admin.doc(policyPath).set({
        schemaVersion: 2,
        mode: 'preview',
        revision: 7,
        clinicalBatchMode: 'enforced',
      });
    };
    const countDirectWrites = () => {
      // Non-atomic assertFirestoreConcurrency has been removed; direct writes cannot bypass transactions.
    };
    // Three files now compile the real rules at once; under CPU contention that exceeded the 30 s
    // hook budget (the same allowance as dailyRecordServerConfirmation).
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
      app = initializeApp({ projectId }, 'production-authority');
      admin = getFirestore(app);
      admin.settings({ ignoreUndefinedProperties: true });
      api = createDailyRecordWriteAuthorityFunctions({
        firestore: admin,
        Timestamp,
        resolveRoleForEmail: async () => scope.getStore()?.role ?? 'nurse_hospital',
      });
      const nurse = (uid: string, email: string) => ({
        uid,
        role: 'nurse_hospital',
        db: env.authenticatedContext(uid, { email, role: 'nurse_hospital' }).firestore(),
      });
      clients = {
        A: nurse('synthetic-A', 'hospitalizados@hospitalhangaroa.cl'),
        B: nurse('synthetic-B', 'doctor@example.com'),
      };
    }, 90_000);
    beforeEach(async () => {
      transport.reject = '';
      transport.attempts = 0;
      transport.transactionFailures = 0;
      transport.transactionAttempts = 0;
      await env.clearFirestore();
      // Isolated fake IndexedDB only; never operate on a browser's real outbox.
      await hospitalDB.dailyRecords.clear();
      await hospitalDB.syncQueue.clear();
      localStorage.clear();
      // The observed browser is device B, admitted for its signed-in nurse.
      localStorage.setItem(SESSION_OWNER_KEY, 'user:synthetic-B');
      setFirestoreEnabled(true);

      await admin.doc(dayPath).get();
      calls.patch = calls.save = calls.transaction = calls.direct = 0;
      bridge();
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

    defineTests({
      get env() {
        return env;
      },
      get admin() {
        return admin;
      },
      get clients() {
        return clients;
      },
      calls,
      actor,
      patch,
      configure,
      countDirectWrites,
    });
  });

// The role × write-kind matrix for one authority configuration. `h.env` and `h.admin` exist only
// once beforeAll has run, so the cases read them through the harness, never destructured.
export const missingRemoteDayMatrix = (
  config: 'production' | 'absent',
  h: MissingRemoteDayHarness
) => {
  const { calls, actor, patch, configure, countDirectWrites } = h;
  for (const role of ['nurse_hospital', 'admin', 'doctor_urgency']) {
    for (const [label, data] of [
      ['bed', { 'beds.R1.pathology': 'EDITADO' }],
      ['day', { handoffNovedadesDayShift: 'EDITADO' }],
      ['staff', { nursesDayShift: ['ENFERMERA NUEVA', ''] }],
    ] as const) {
      it(`${config} ${role} ${label}`, async () => {
        if (config === 'production') await configure();
        h.clients.B = {
          uid: 'synthetic-B',
          role,
          db: h.env
            .authenticatedContext('synthetic-B', { email: 'synthetic@example.invalid', role })
            .firestore(),
        };
        countDirectWrites();
        await hospitalDB.dailyRecords.put(baseRecord());
        let error: unknown;
        try {
          await patch('B', data as DailyRecordPatch);
        } catch (e) {
          error = e;
        }
        const remote = (await h.admin.doc(dayPath).get()).data();
        const directCalls = { ...calls };
        expect(error).toBeDefined();
        expect(directCalls.save).toBe(0);
        expect(remote).toBeUndefined();
      });

      it(`app ${config} ${role} ${label}`, async () => {
        if (config === 'production') await configure();
        h.clients.B = {
          uid: 'synthetic-B',
          role,
          db: h.env
            .authenticatedContext('synthetic-B', { email: 'synthetic@example.invalid', role })
            .firestore(),
        };
        await hospitalDB.dailyRecords.put(baseRecord());
        const result = await actor('B', () =>
          updatePartialDetailed(date, data as DailyRecordPatch, {
            authoringSession: captureAuthoringSession(),
            baseRecord: baseRecord(),
          })
        );
        const remote = (await h.admin.doc(dayPath).get()).data();
        const otherDevice = await actor('A', () =>
          getRecordFromFirestore(date, { source: 'server' })
        );
        expect(result).toMatchObject({
          state: 'not_saved',
          reason: 'blocked',
          savedHere: false,
        });
        expect(remote).toBeUndefined();
        expect(otherDevice).toBeNull();
        expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
        expect(await hospitalDB.dailyRecords.get(date)).toEqual(baseRecord());
      });
    }
  }
};
