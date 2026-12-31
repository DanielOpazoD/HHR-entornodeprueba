import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from 'firebase-admin/app';
import type { Firestore } from 'firebase-admin/firestore';
const require = createRequire(import.meta.url);
const requireFunctions = createRequire(new URL('../../../functions/package.json', import.meta.url));
const { initializeApp, deleteApp } = requireFunctions(
  'firebase-admin/app'
) as typeof import('firebase-admin/app');
const { getFirestore } = requireFunctions(
  'firebase-admin/firestore'
) as typeof import('firebase-admin/firestore');
const {
  createCudyrHistoryFunctions,
} = require('../../../functions/lib/cudyr/cudyrHistoryFunctions.js');
const { createHash } = require('node:crypto') as typeof import('node:crypto');
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
describe('daily CUDYR eligibility decisions', () => {
  let app: App, db: Firestore;
  const hospital = 'hospitals/hanga_roa';
  const context = {
    auth: { uid: 'reviewer', token: { email: 'synthetic@example.com', name: 'Revisor' } },
  };
  const request = {
    kind: 'save-daily-exclusion',
    schemaVersion: 1,
    confirmed: true,
    date: '2026-07-02',
    clinicalEpisodeId: 'synthetic-episode',
    expectedRevision: 0,
    operationId: '00000000-0000-4000-8000-000000000001',
    reason: 'not_hospitalized',
    note: 'Salida física verificada.',
  };
  const create = (role = 'nurse_hospital', access = true) =>
    createCudyrHistoryFunctions({
      firestore: db,
      resolveRoleForEmail: async () => role,
      hasCallableClinicalAccess: async () => access,
    });
  beforeAll(async () => {
    if (!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || ''))
      throw new Error('Local emulator required');
    app = initializeApp({ projectId: 'demo-hhr-cudyr-exclusion' }, 'cudyr-exclusion');
    db = getFirestore(app);
    await db.doc(hospital + '/dailyRecords/2026-07-02').set({
      date: '2026-07-02',
      beds: {
        R1: {
          clinicalEpisodeId: request.clinicalEpisodeId,
          patientName: 'Sintético',
          cudyr: 'D3',
        },
      },
    });
  });
  afterAll(async () => {
    if (db) await db.terminate();
    if (app) await deleteApp(app);
  });
  it('requires clinical read access and a permitted writer role', async () => {
    await expect(create().archiveCudyrHistorySantiago.run({ data: request })).rejects.toMatchObject(
      {
        code: 'unauthenticated',
      }
    );
    for (const role of ['viewer', 'doctor_specialist', 'doctor_urgency', 'editor'])
      await expect(
        create(role).archiveCudyrHistorySantiago.run({ data: request, ...context })
      ).rejects.toMatchObject({
        code: 'permission-denied',
      });
    await expect(
      create('viewer', false).readCudyrHistorySantiago.run({
        data: { kind: 'daily-exclusions', month: '2026-07' },
        ...context,
      })
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });
  it('requires the precise episode in that daily census', async () => {
    await expect(
      create().archiveCudyrHistorySantiago.run({
        data: { ...request, clinicalEpisodeId: 'other-episode' },
        ...context,
      })
    ).rejects.toMatchObject({ code: 'failed-precondition' });
    await expect(
      create().archiveCudyrHistorySantiago.run({
        data: { ...request, date: '2026-07-03' },
        ...context,
      })
    ).rejects.toMatchObject({ code: 'failed-precondition' });
  });
  it('persists once, rejects stale edits, retains withdrawal audit and never changes patient data', async () => {
    const fns = create();
    const before = (await db.doc(hospital + '/dailyRecords/2026-07-02').get()).data();
    const a = await fns.archiveCudyrHistorySantiago.run({
      data: { ...request, updatedBy: { uid: 'forged' } },
      ...context,
    });
    expect(a.exclusion.updatedBy.uid).toBe(context.auth.uid);
    expect(await fns.archiveCudyrHistorySantiago.run({ data: request, ...context })).toEqual(a);
    await expect(
      fns.archiveCudyrHistorySantiago.run({
        data: { ...request, note: 'Changed payload' },
        ...context,
      })
    ).rejects.toMatchObject({ code: 'already-exists' });
    const update = {
      ...request,
      reason: null,
      operationId: '00000000-0000-4000-8000-000000000002',
    };
    await expect(
      fns.archiveCudyrHistorySantiago.run({ data: update, ...context })
    ).rejects.toMatchObject({
      code: 'aborted',
    });
    const b = await fns.archiveCudyrHistorySantiago.run({
      data: { ...update, expectedRevision: 1 },
      ...context,
    });
    expect(b.exclusion).toMatchObject({ reason: null, revision: 2 });
    const read = await fns.readCudyrHistorySantiago.run({
      data: { kind: 'daily-exclusions', month: '2026-07' },
      ...context,
    });
    expect(read.exclusions).toHaveLength(1);
    expect(read.exclusions[0].reason).toBeNull();
    expect(
      (
        await db
          .collection(hospital + '/cudyrDailyExclusions/' + a.exclusion.id + '/revisions')
          .get()
      ).size
    ).toBe(2);
    // Regulated new exclusion reasons persist with an empty optional note, while other_clinical requires one.
    const regulated = await fns.archiveCudyrHistorySantiago.run({
      data: {
        ...request,
        reason: 'discharged_before_cutoff',
        note: '',
        expectedRevision: 2,
        operationId: '00000000-0000-4000-8000-000000000003',
      },
      ...context,
    });
    expect(regulated.exclusion).toMatchObject({
      reason: 'discharged_before_cutoff',
      note: '',
      revision: 3,
    });
    await expect(
      fns.archiveCudyrHistorySantiago.run({
        data: {
          ...request,
          reason: 'other_clinical',
          note: '',
          expectedRevision: 3,
          operationId: '00000000-0000-4000-8000-000000000004',
        },
        ...context,
      })
    ).rejects.toMatchObject({ code: 'invalid-argument' });
    expect((await db.doc(hospital + '/dailyRecords/2026-07-02').get()).data()).toEqual(before);
  });
  describe('a discharge without episode', () => {
    const day = '2026-07-05';
    const dischargeId = 'rayen-egreso:P123456785:' + day;
    const { clinicalEpisodeId: _episode, ...base } = request;
    const discharge = {
      ...base,
      date: day,
      dischargeId,
      reason: 'under_eight_hours',
      operationId: '00000000-0000-4000-8000-000000000101',
    };
    beforeAll(async () => {
      const movement = (id: string, patch = {}) => ({
        id,
        patientName: 'Paciente Pasaporte Sintético',
        rut: 'P123456785',
        bedId: '',
        ...patch,
      });
      await db.doc(hospital + '/dailyRecords/' + day).set({
        date: day,
        beds: {},
        discharges: [
          movement(dischargeId),
          movement('with-episode', { clinicalEpisodeId: 'synthetic-episode-2' }),
          movement('with-original-episode', {
            originalData: { clinicalEpisodeId: 'synthetic-episode-3' },
          }),
          movement('deleted', { deletedAt: '2026-07-05T10:00:00Z' }),
          movement('unnamed', { patientName: ' ' }),
        ],
        transfers: [movement('transfer')],
      });
    });
    it('rejects a discharge that is absent, deleted, unnamed, has an episode or is not a discharge', async () => {
      for (const id of [
        'invented',
        'with-episode',
        'with-original-episode',
        'deleted',
        'unnamed',
        'transfer',
      ])
        await expect(
          create().archiveCudyrHistorySantiago.run({
            data: { ...discharge, dischargeId: id },
            ...context,
          })
        ).rejects.toMatchObject({ code: 'failed-precondition' });
      await expect(
        create().archiveCudyrHistorySantiago.run({
          data: { ...discharge, date: '2026-07-02' },
          ...context,
        })
      ).rejects.toMatchObject({ code: 'failed-precondition' });
      await expect(
        create().archiveCudyrHistorySantiago.run({
          data: { ...discharge, reason: 'cma' },
          ...context,
        })
      ).rejects.toMatchObject({ code: 'invalid-argument' });
      for (const role of ['viewer', 'doctor_specialist', 'doctor_urgency', 'editor'])
        await expect(
          create(role).archiveCudyrHistorySantiago.run({ data: discharge, ...context })
        ).rejects.toMatchObject({ code: 'permission-denied' });
      expect(
        (
          await db
            .collection(hospital + '/cudyrDailyExclusions')
            .where('date', '==', day)
            .get()
        ).size
      ).toBe(0);
    });
    it('saves an authored decision under its own stable key, for admin and nurse_hospital alike', async () => {
      const before = (await db.doc(hospital + '/dailyRecords/' + day).get()).data();
      const saved = await create('nurse_hospital').archiveCudyrHistorySantiago.run({
        data: discharge,
        ...context,
      });
      expect(saved.exclusion).toMatchObject({
        id: sha([day, 'discharge', dischargeId]),
        date: day,
        clinicalEpisodeId: '',
        dischargeId,
        reason: 'under_eight_hours',
        revision: 1,
        updatedBy: { uid: 'reviewer', role: 'nurse_hospital' },
      });
      const withdrawn = await create('admin').archiveCudyrHistorySantiago.run({
        data: {
          ...discharge,
          reason: null,
          expectedRevision: 1,
          operationId: '00000000-0000-4000-8000-000000000102',
        },
        ...context,
      });
      expect(withdrawn.exclusion).toMatchObject({ id: saved.exclusion.id, revision: 2 });
      const read = await create().readCudyrHistorySantiago.run({
        data: { kind: 'daily-exclusions', month: '2026-07' },
        ...context,
      });
      expect(read.exclusions.find((e: { date: string }) => e.date === day)).toMatchObject({
        dischargeId,
        month: '2026-07',
        revision: 2,
      });
      // The episode decision keeps its original key.
      expect(read.exclusions.find((e: { date: string }) => e.date === '2026-07-02').id).toBe(
        sha(['2026-07-02', request.clinicalEpisodeId])
      );
      expect(
        (
          await db
            .collection(hospital + '/cudyrDailyExclusions/' + saved.exclusion.id + '/revisions')
            .get()
        ).size
      ).toBe(2);
      expect((await db.doc(hospital + '/dailyRecords/' + day).get()).data()).toEqual(before);
    });
  });
});
