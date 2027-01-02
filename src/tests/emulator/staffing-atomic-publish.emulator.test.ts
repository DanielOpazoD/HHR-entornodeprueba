import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import {
  getFirestore,
  Timestamp,
  type Firestore as AdminFirestore,
} from 'firebase-admin/firestore';
import { DataFactory } from '@/tests/factories/DataFactory';
import { resolveFirestoreRulesEmulatorConfig } from '@/tests/security/firestoreRulesEmulatorConfig';
import { createDailyRecordWriteAuthorityFunctions } from '@/tests/functions/dailyRecordWriteAuthorityFunctions.test-support';
import * as authority from '@/services/storage/firestore/dailyRecordAuthorityCallableClient';
import { updateRecordPartial } from '@/services/storage/firestore/firestoreRecordWrites';
import { docToRecord } from '@/services/storage/firestore/firestoreShared';
import {
  buildDetailedStaffingPatch,
  resolveDetailedStaffingState,
  updateDetailedStaffingStandardSlot,
} from '@/services/staff/dailyRecordDetailedStaffing';

const enabled = process.env.RUN_FIRESTORE_EMULATOR_TESTS === '1';
const date = '2026-10-27';
const dayPath = `hospitals/hanga_roa/dailyRecords/${date}`;
const projectId = 'demo-hhr-staffing-atomic';
const base = () =>
  DataFactory.createMockDailyRecord(date, {
    beds: {},
    lastUpdated: `${date}T10:00:00.000Z`,
    dateTimestamp: Date.parse(`${date}T00:00:00.000Z`),
    nursesDayShift: ['SYNTHETIC BASE NURSE'],
    tensDayShift: ['SYNTHETIC BASE TENS'],
  });

let environment: RulesTestEnvironment;
let app: App;
let admin: AdminFirestore;
let api: ReturnType<typeof createDailyRecordWriteAuthorityFunctions>;

beforeAll(async () => {
  if (!enabled) return;
  const { host, port } = resolveFirestoreRulesEmulatorConfig(process.env.FIRESTORE_EMULATOR_HOST);
  expect(['127.0.0.1', 'localhost']).toContain(host);
  environment = await initializeTestEnvironment({
    projectId,
    firestore: { host, port, rules: readFileSync(resolve('firestore.rules'), 'utf8') },
  });
  await environment.clearFirestore();
  app = initializeApp({ projectId }, 'staffing-atomic-publish');
  admin = getFirestore(app);
  admin.settings({ ignoreUndefinedProperties: true });
  api = createDailyRecordWriteAuthorityFunctions({
    firestore: admin,
    Timestamp,
    resolveRoleForEmail: async () => 'admin',
  });
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-27T16:00:00.000Z') });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (environment) await environment.cleanup();
  if (admin) await admin.terminate();
  if (app) await deleteApp(app);
});

it('preserves concurrent staffing through server authority and accepts the second edit only after a fresh base', async () => {
  await admin.doc(dayPath).set(base());

  let arrivals = 0;
  let release!: () => void;
  const bothArrived = new Promise<void>(resolve => {
    release = resolve;
  });
  let gateArmed = true;

  vi.spyOn(authority, 'patchDailyRecordWithClinicalAuthorityCallable').mockImplementation(
    async payload => {
      if (gateArmed) {
        if (++arrivals === 2) release();
        await bothArrived;
      }
      try {
        return await api.patchDailyRecordWithClinicalAuthoritySantiago.run({
          data: payload,
          auth: {
            uid: `synthetic-staff-${arrivals}`,
            token: { email: 'admin@example.invalid' },
          },
        });
      } catch (error) {
        throw authority.normalizeDailyRecordAuthorityError(error);
      }
    }
  );

  const patch = (role: 'nurse' | 'tens', name: string, record = base()) =>
    buildDetailedStaffingPatch(
      updateDetailedStaffingStandardSlot(
        resolveDetailedStaffingState(record, date),
        'day',
        role,
        0,
        name
      )
    );

  const results = await Promise.allSettled([
    updateRecordPartial(date, patch('nurse', 'SYNTHETIC A'), base().lastUpdated, {
      historyPolicy: 'skip',
    }),
    updateRecordPartial(date, patch('tens', 'SYNTHETIC B'), base().lastUpdated, {
      historyPolicy: 'skip',
    }),
  ]);
  gateArmed = false;

  const fulfilled = results.filter(result => result.status === 'fulfilled');
  const rejected = results.filter(result => result.status === 'rejected');
  expect(fulfilled).toHaveLength(1);
  expect(rejected).toMatchObject([{ reason: { name: 'ConcurrencyError' } }]);

  const storedData = (await admin.doc(dayPath).get()).data();
  if (!storedData) throw new Error('Missing synthetic census after concurrent writes');
  const fresh = docToRecord(
    {
      ...storedData,
      lastUpdated:
        storedData.lastUpdated instanceof Timestamp
          ? storedData.lastUpdated.toDate().toISOString()
          : storedData.lastUpdated,
    },
    date
  );
  const loserRole = results[0].status === 'fulfilled' ? 'tens' : 'nurse';
  const loserName = loserRole === 'tens' ? 'SYNTHETIC B' : 'SYNTHETIC A';

  await updateRecordPartial(date, patch(loserRole, loserName, fresh), fresh.lastUpdated, {
    historyPolicy: 'skip',
  });
  const finalData = (await admin.doc(dayPath).get()).data();
  expect(finalData?.nursesDayShift).toContain('SYNTHETIC A');
  expect(finalData?.tensDayShift).toContain('SYNTHETIC B');
});
