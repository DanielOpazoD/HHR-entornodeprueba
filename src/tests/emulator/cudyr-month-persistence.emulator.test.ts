import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from 'firebase-admin/app';
import type { Firestore } from 'firebase-admin/firestore';
import { utils, write } from 'xlsx';
import { supplementRequest } from '@/tests/fixtures/cudyrSupplementFixture';
import { mergeCudyrMonthProjection } from '@/services/cudyr/cudyrMonthProjectionService';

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

const makeDailyRecord = (
  date: string,
  episodeId: string,
  category?: string,
  admissionDate = '2026-07-25'
) => ({
  date,
  lastUpdated: `${date}T23:00:00.000Z`,
  beds: {
    R1: {
      bedId: 'R1',
      patientName: 'Paciente Persistencia',
      firstName: 'Paciente',
      lastName: 'Persistencia',
      secondLastName: '',
      rut: '11.111.111-1',
      documentType: 'RUT',
      clinicalEpisodeId: episodeId,
      bedMode: 'Cama',
      admissionDate,
      admissionTime: '10:00',
      pathology: 'Diagnóstico sintético',
      ...(category
        ? {
            evaluationScores: {
              cudyr: {
                category,
                recordedDate: date,
                source: 'Eloísa · Gestión de Camas',
              },
            },
          }
        : {}),
    },
  },
  discharges: [],
  transfers: [],
  cma: [],
  nurses: ['', ''],
  nursesDayShift: ['', ''],
  nursesNightShift: ['', ''],
  tensDayShift: ['', '', ''],
  tensNightShift: ['', '', ''],
  activeExtraBeds: [],
});

const makeObservation = (id: string, censusDate: string, episodeId: string, category: string) => ({
  schemaVersion: 1,
  id,
  eventKey: `ev-${id}`,
  censusDate,
  attributionRule: 'hhr-night-v1',
  firstCapturedAt: `${censusDate}T23:30:00.000Z`,
  lastVerifiedAt: `${censusDate}T23:30:00.000Z`,
  firstCapturedBy: 'nurse@example.com',
  firstCaptureRunId: 'run-1',
  lastVerifiedRunId: 'run-1',
  captureCensusDate: censusDate,
  captureContexts: [],
  evaluation: {
    clinicalEpisodeId: episodeId,
    source: 'gestion_camas',
    sourceEvaluationId: `src-${id}`,
    category,
    recordedAt: `${censusDate}T23:10:00-06:00`,
    author: 'Enfermera Sintética',
    authorId: 'enf-1',
    authorRole: 'Enfermería',
    dependencyScore: 5,
    riskScore: 4,
  },
});

const makeCompleteCapture = (
  id: string,
  censusDate: string,
  episodeId: string,
  observationIds: string[],
  observedAt: string
) => ({
  schemaVersion: 1,
  id,
  censusDate,
  observationIds,
  receivedAt: observedAt,
  receivedBy: 'nurse@example.com',
  verifiedRunId: 'run-1',
  captureContexts: [],
  capture: {
    id: `cap-group-${id}`,
    clinicalEpisodeId: episodeId,
    sourceRunId: 'run-1',
    observedAt,
    status: 'observed',
    metadataStatus: 'complete',
    part: 0,
    totalParts: 1,
    totalEvaluations: observationIds.length,
  },
});

describe('Policy v3 daily CUDYR persistence, immutability, surgical invalidation & 1-call summaries', () => {
  let app: App;
  let db: Firestore;
  const hospitalPath = 'hospitals/hanga_roa';
  const month = '2026-09';
  const context = {
    auth: {
      uid: 'synthetic-v3-nurse',
      token: { email: 'nurse@example.com', name: 'Enfermera Revisora' },
    },
  };
  const createFns = (role = 'nurse_hospital', access = true) =>
    createCudyrHistoryFunctions({
      firestore: db,
      resolveRoleForEmail: async () => role,
      hasCallableClinicalAccess: async () => access,
    });

  beforeAll(async () => {
    if (!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || ''))
      throw new Error('Local emulator required.');
    app = initializeApp({ projectId: 'demo-hhr-cudyr-v3-months' }, 'cudyr-v3-months');
    db = getFirestore(app);
  });

  afterAll(async () => {
    if (db) await db.terminate();
    if (app) await deleteApp(app);
  });

  it('materializes month days once, keeps conforme days immutable under new XLS & dailyRecord edits, invalidates surgically on exclusion/discharge, and approves v3', async () => {
    const fns = createFns();
    const episodeId = 'ep-v3-001';

    // Seed all 30 days of 2026-09:
    // - Day 1..29: complete CUDYR observations + post-noon captures => `conforme`!
    // - Day 30: census present, NO observation and NO capture => `pending / missing_eloisa`!
    const writes: Promise<unknown>[] = [];
    for (let day = 1; day <= 30; day += 1) {
      const date = `${month}-${String(day).padStart(2, '0')}`;
      const isPendingDay = day === 30;
      writes.push(
        db
          .doc(`${hospitalPath}/dailyRecords/${date}`)
          .set(makeDailyRecord(date, episodeId, isPendingDay ? undefined : 'C2'))
      );
      if (!isPendingDay) {
        const obsId = `obs-${date}`;
        writes.push(
          db
            .doc(`${hospitalPath}/cudyrHistory/${obsId}`)
            .set(makeObservation(obsId, date, episodeId, 'C2'))
        );
        // Observed cleanly after D+1 12:00 Pacific/Easter.
        writes.push(
          db
            .doc(`${hospitalPath}/cudyrCaptures/cap-${date}`)
            .set(
              makeCompleteCapture(
                `cap-${date}`,
                date,
                episodeId,
                [obsId],
                '2026-10-05T18:00:00.000Z'
              )
            )
        );
      }
    }
    await Promise.all(writes);

    // 1. Concurrent initial opens converge cleanly to revision 1 per day without duplicate revision docs.
    const [firstOpen, secondOpen] = await Promise.all([
      fns.readCudyrHistorySantiago.run({
        data: { kind: 'month-projection', month, detail: 'control' },
        ...context,
      }),
      fns.readCudyrHistorySantiago.run({
        data: { kind: 'month-projection', month, detail: 'control' },
        ...context,
      }),
    ]);

    expect(firstOpen.policyVersion).toBe(3);
    expect(secondOpen.policyVersion).toBe(3);
    expect(firstOpen.days['2026-09-01'].state).toBe('conforme');
    expect(firstOpen.days['2026-09-01'].revision).toBe(1);
    expect(firstOpen.days['2026-09-01'].needsEloisa).toBe(false);
    expect(firstOpen.days['2026-09-30'].state).toBe('pending');
    expect(firstOpen.days['2026-09-30'].reason).toBe('missing_eloisa');
    expect(firstOpen.days['2026-09-30'].needsEloisa).toBe(true);

    const revDocsAfterOpen = await db.collection(`${hospitalPath}/cudyrMonths/${month}/days`).get();
    expect(revDocsAfterOpen.size).toBe(30);

    // 2. Re-reading with complete knownDays + knownRevision returns `unchanged` with 0 changedDays.
    const unchanged = await fns.readCudyrHistorySantiago.run({
      data: {
        kind: 'month-projection',
        month,
        detail: 'control',
        knownRevision: Math.max(firstOpen.revision, secondOpen.revision),
        knownDays: Object.fromEntries(
          Object.entries(firstOpen.days).map(([d, entry]) => [
            d,
            (entry as { revision: number }).revision,
          ])
        ),
      },
      ...context,
    });
    expect(unchanged.state).toBe('unchanged');
    expect(unchanged.changedDays).toEqual([]);

    // 3. Recovery plan returns exact per-day states without reading day docs.
    const recoveryPlan = await fns.readCudyrHistorySantiago.run({
      data: { kind: 'recovery-plan', dates: ['2026-09-01', '2026-09-30'] },
      ...context,
    });
    expect(recoveryPlan.days['2026-09-01']).toMatchObject({
      state: 'conforme',
      needsEloisa: false,
      dirty: false,
    });
    expect(recoveryPlan.days['2026-09-30']).toMatchObject({
      state: 'pending',
      reason: 'missing_eloisa',
      needsEloisa: true,
      dirty: false,
    });

    // 4. Immutability test: routine dailyRecord edit AND new monthly supplement MUST NOT touch conforme day 2026-09-01!
    const day1RevBefore = firstOpen.days['2026-09-01'].revision;
    const day1FpBefore = firstOpen.days['2026-09-01'].fingerprint;

    await db.doc(`${hospitalPath}/dailyRecords/2026-09-01`).update({
      lastUpdated: '2026-10-15T12:00:00.000Z',
    });

    // Upload a new supplement for 2026-10 (covers night 2026-09-30 via day 1 of October!).
    const supPayload = supplementRequest();
    await fns.archiveCudyrHistorySantiago.run({
      data: {
        ...supPayload,
        kind: 'import-monthly-supplement',
        operationId: '00000000-0000-4000-8000-000000000099',
        confirmed: true,
      },
      ...context,
    });

    const indexAfterSupplement = (
      await db.doc(`${hospitalPath}/cudyrMonths/${month}`).get()
    ).data()!;
    expect(indexAfterSupplement.days['2026-09-01'].dirty).toBeUndefined();
    expect(indexAfterSupplement.days['2026-09-30'].dirty).toMatchObject({
      kind: 'monthly-supplement',
    });

    const afterExternalEvents = await fns.readCudyrHistorySantiago.run({
      data: {
        kind: 'month-projection',
        month,
        detail: 'control',
        knownDays: { '2026-09-01': day1RevBefore },
      },
      ...context,
    });
    expect(afterExternalEvents.days['2026-09-01'].revision).toBe(day1RevBefore);
    expect(afterExternalEvents.days['2026-09-01'].fingerprint).toBe(day1FpBefore);
    expect(
      afterExternalEvents.changedDays.some((d: { date: string }) => d.date === '2026-09-01')
    ).toBe(false);
    // Mutable day 30 absorbed the newly imported October supplement evidence -> r2.
    expect(afterExternalEvents.days['2026-09-30'].revision).toBe(2);

    // 5. Surgical invalidation: manual exclusion on 2026-09-30 marks ONLY day 30 dirty -> becomes conforme r3!
    await fns.archiveCudyrHistorySantiago.run({
      data: {
        kind: 'save-daily-exclusion',
        schemaVersion: 1,
        confirmed: true,
        date: '2026-09-30',
        clinicalEpisodeId: episodeId,
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000000101',
        reason: 'under_eight_hours',
        note: 'Menos de 8 horas confirmado',
      },
      ...context,
    });

    const indexAfterExcl = (await db.doc(`${hospitalPath}/cudyrMonths/${month}`).get()).data()!;
    expect(indexAfterExcl.days['2026-09-30'].dirty).toMatchObject({ kind: 'daily-exclusion' });
    expect(indexAfterExcl.days['2026-09-01'].dirty).toBeUndefined();

    const afterExclRead = await fns.readCudyrHistorySantiago.run({
      data: {
        kind: 'month-projection',
        month,
        detail: 'control',
        knownDays: Object.fromEntries(
          Array.from({ length: 29 }, (_, idx) => [
            `${month}-${String(idx + 1).padStart(2, '0')}`,
            1,
          ])
        ),
      },
      ...context,
    });
    expect(afterExclRead.changedDays).toHaveLength(1);
    expect(afterExclRead.changedDays[0].date).toBe('2026-09-30');
    expect(afterExclRead.days['2026-09-30'].state).toBe('conforme');
    expect(afterExclRead.days['2026-09-30'].revision).toBe(3);
    expect(afterExclRead.days['2026-09-01'].revision).toBe(1);

    // 6. Policy v3 approve_census: validates revisions & fingerprints, rejects stale month revision, publishes official badge.
    const v3Days = Array.from({ length: 30 }, (_, idx) => {
      const date = `${month}-${String(idx + 1).padStart(2, '0')}`;
      return {
        date,
        revision: afterExclRead.days[date].revision,
        fingerprint: afterExclRead.days[date].fingerprint,
      };
    });
    await expect(
      fns.archiveCudyrHistorySantiago.run({
        data: {
          kind: 'save-verified-context',
          action: 'approve_census',
          schemaVersion: 1,
          policyVersion: 3,
          confirmed: true,
          month,
          expectedRevision: 0,
          expectedMonthRevision: 0,
          operationId: 'v3-approval-stale-0001',
          reason: 'Cierre oficial mensual v3 con revisión desactualizada.',
          days: v3Days,
        },
        ...context,
      })
    ).rejects.toMatchObject({ code: 'aborted' });

    const approved = await fns.archiveCudyrHistorySantiago.run({
      data: {
        kind: 'save-verified-context',
        action: 'approve_census',
        schemaVersion: 1,
        policyVersion: 3,
        confirmed: true,
        month,
        expectedRevision: 0,
        expectedMonthRevision: afterExclRead.revision,
        operationId: 'v3-approval-valid-0001',
        reason: 'Todos los días de 2026-09 están conformes y auditados.',
        days: v3Days,
      },
      ...context,
    });
    expect(approved.persisted).toBe(true);
    expect(approved.officialVersion).toMatch(/^[a-f0-9]{64}$/);

    // 7. 1-call indicator-summary reads the month index directly with Oficial quality & exact totals.
    const indicator = await fns.readCudyrHistorySantiago.run({
      data: { kind: 'indicator-summary', throughMonth: month },
      ...context,
    });
    expect(indicator.months[month]).toMatchObject({
      state: 'ready',
      eligible: 29,
      categorized: 29,
      through: '2026-09-30',
      quality: 'Oficial',
      pendingDays: 0,
    });
    expect(indicator.months['2026-08'].state).toBe('missing');

    // 8. Discharge correction surgically invalidates days containing episodeId and clears official badge.
    await fns.archiveCudyrHistorySantiago.run({
      data: {
        kind: 'correct-discharge',
        schemaVersion: 1,
        confirmed: true,
        clinicalEpisodeId: episodeId,
        authorityDate: '2026-09-15',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000000202',
        actualDischarge: { date: '2026-09-10', time: '14:00', timeZone: 'Pacific/Easter' },
        reason: 'Alta real corregida por auditoría clínica.',
      },
      ...context,
    });
    const indexAfterDischarge = (
      await db.doc(`${hospitalPath}/cudyrMonths/${month}`).get()
    ).data()!;
    expect(indexAfterDischarge.official).toBeUndefined();
    expect(indexAfterDischarge.days['2026-09-15'].dirty).toMatchObject({
      kind: 'discharge-correction',
    });
  }, 60_000);

  it('handles approval -> other-day edit -> explicit empty withdraw -> re-approval identically on clean and warm reads (P1-8)', async () => {
    const fns = createFns();
    const targetMonth = '2026-08';
    const ep = 'ep-withdraw-1';
    const writes: Promise<unknown>[] = [];
    for (let day = 1; day <= 31; day += 1) {
      const date = `${targetMonth}-${String(day).padStart(2, '0')}`;
      writes.push(
        db.doc(`${hospitalPath}/dailyRecords/${date}`).set(makeDailyRecord(date, ep, 'C2'))
      );
      const obsId = `obs-w-${date}`;
      writes.push(
        db.doc(`${hospitalPath}/cudyrHistory/${obsId}`).set(makeObservation(obsId, date, ep, 'C2'))
      );
      writes.push(
        db
          .doc(`${hospitalPath}/cudyrCaptures/cap-w-${date}`)
          .set(makeCompleteCapture(`cap-w-${date}`, date, ep, [obsId], '2026-09-05T18:00:00.000Z'))
      );
    }
    await Promise.all(writes);

    const initial = await fns.readCudyrHistorySantiago.run({
      data: { kind: 'month-projection', month: targetMonth, detail: 'control' },
      ...context,
    });
    const warm0 = mergeCudyrMonthProjection(targetMonth, initial);
    const approveDays = Array.from({ length: 31 }, (_, i) => {
      const date = `${targetMonth}-${String(i + 1).padStart(2, '0')}`;
      return {
        date,
        revision: initial.days[date].revision,
        fingerprint: initial.days[date].fingerprint,
      };
    });

    await fns.archiveCudyrHistorySantiago.run({
      data: {
        kind: 'save-verified-context',
        action: 'approve_census',
        schemaVersion: 1,
        policyVersion: 3,
        confirmed: true,
        month: targetMonth,
        expectedRevision: 0,
        expectedMonthRevision: initial.revision,
        operationId: 'v3-approve-withdraw-01',
        reason: 'Cierre oficial 2026-08 completo para prueba de revocación.',
        days: approveDays,
      },
      ...context,
    });

    // Clean read vs warm incremental read both show per-day reconstructionApproval on day 1 & day 2.
    const cleanApproved = mergeCudyrMonthProjection(
      targetMonth,
      await fns.readCudyrHistorySantiago.run({
        data: { kind: 'month-projection', month: targetMonth, detail: 'control' },
        ...context,
      })
    );
    const warmApproved = mergeCudyrMonthProjection(
      targetMonth,
      await fns.readCudyrHistorySantiago.run({
        data: {
          kind: 'month-projection',
          month: targetMonth,
          detail: 'control',
          knownDays: Object.fromEntries(approveDays.map(d => [d.date, d.revision])),
        },
        ...context,
      }),
      warm0
    );
    expect(cleanApproved.officialSnapshot?.version).toBeTruthy();
    expect(warmApproved.officialSnapshot?.version).toBe(cleanApproved.officialSnapshot?.version);
    expect(
      cleanApproved.coverage.find(d => d.date === '2026-08-01')?.reconstructionApproval?.approvedBy
    ).toBe('Enfermera Revisora');
    expect(
      warmApproved.coverage.find(d => d.date === '2026-08-01')?.reconstructionApproval
    ).toEqual(cleanApproved.coverage.find(d => d.date === '2026-08-01')?.reconstructionApproval);

    // Modify ONLY day 2 via exclusion -> official clears, day 2 loses approval, untouched day 1 stays consistent on clean AND warm!
    await fns.archiveCudyrHistorySantiago.run({
      data: {
        kind: 'save-daily-exclusion',
        schemaVersion: 1,
        confirmed: true,
        date: '2026-08-02',
        clinicalEpisodeId: ep,
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000000802',
        reason: 'under_eight_hours',
        note: 'Exclusión día 2',
      },
      ...context,
    });
    const cleanAfterDay2 = mergeCudyrMonthProjection(
      targetMonth,
      await fns.readCudyrHistorySantiago.run({
        data: { kind: 'month-projection', month: targetMonth, detail: 'control' },
        ...context,
      })
    );
    const warmAfterDay2 = mergeCudyrMonthProjection(
      targetMonth,
      await fns.readCudyrHistorySantiago.run({
        data: {
          kind: 'month-projection',
          month: targetMonth,
          detail: 'control',
          knownDays: Object.fromEntries(approveDays.map(d => [d.date, d.revision])),
        },
        ...context,
      }),
      warmApproved
    );
    expect(cleanAfterDay2.officialSnapshot).toBeUndefined();
    expect(warmAfterDay2.officialSnapshot).toBeUndefined();
    expect(
      cleanAfterDay2.coverage.find(d => d.date === '2026-08-02')?.reconstructionApproval
    ).toBeUndefined();
    expect(
      warmAfterDay2.coverage.find(d => d.date === '2026-08-02')?.reconstructionApproval
    ).toBeUndefined();
    expect(
      warmAfterDay2.coverage.find(d => d.date === '2026-08-01')?.reconstructionApproval
    ).toEqual(cleanAfterDay2.coverage.find(d => d.date === '2026-08-01')?.reconstructionApproval);

    // Explicit `withdraw` with ZERO documentary entries MUST revoke official badge and all per-day approvals!
    await fns.archiveCudyrHistorySantiago.run({
      data: {
        kind: 'save-verified-context',
        action: 'withdraw',
        schemaVersion: 1,
        confirmed: true,
        month: targetMonth,
        expectedRevision: 1,
        operationId: 'v3-withdraw-empty-001',
        reason: 'Retiro explícito de cierre oficial mensual sin entradas documentales.',
        entries: [],
        files: [],
        reconstructedDays: [],
      },
      ...context,
    });
    const cleanWithdrawReply = await fns.readCudyrHistorySantiago.run({
      data: { kind: 'month-projection', month: targetMonth, detail: 'control' },
      ...context,
    });
    const warmWithdrawReply = await fns.readCudyrHistorySantiago.run({
      data: {
        kind: 'month-projection',
        month: targetMonth,
        detail: 'control',
        knownDays: Object.fromEntries(
          Object.entries(cleanAfterDay2.dayStatuses || {}).map(([d, s]) => [d, s.revision || 1])
        ),
      },
      ...context,
    });
    const cleanAfterWithdraw = mergeCudyrMonthProjection(targetMonth, cleanWithdrawReply);
    const warmAfterWithdraw = mergeCudyrMonthProjection(
      targetMonth,
      warmWithdrawReply,
      warmAfterDay2
    );
    expect(cleanAfterWithdraw.officialSnapshot).toBeUndefined();
    expect(warmAfterWithdraw.officialSnapshot).toBeUndefined();
    expect(cleanAfterWithdraw.coverage.every(day => day.reconstructionApproval === undefined)).toBe(
      true
    );
    expect(warmAfterWithdraw.coverage.every(day => day.reconstructionApproval === undefined)).toBe(
      true
    );
    // P2-E: Ordinary untouched day 1 MUST stay at revision 1 (conforme) — withdrawing monthly
    // approval must NOT mint redundant revisions or reopen ordinary already-conforme days!
    expect(cleanWithdrawReply.days['2026-08-01'].revision).toBe(1);
    expect(cleanWithdrawReply.days['2026-08-01'].state).toBe('conforme');
    // Server MUST immediately return the incremented `reviewRevision` so the UI button can
    // re-approve without manual overrides or stale `aborted` conflicts.
    expect(cleanWithdrawReply.reviewRevision).toBe(2);
    expect(warmWithdrawReply.reviewRevision).toBe(2);

    // Complete the full lifecycle: re-approve cleanly using ONLY server-returned revisions!
    const reapproveDays = Array.from({ length: 31 }, (_, i) => {
      const date = `${targetMonth}-${String(i + 1).padStart(2, '0')}`;
      return {
        date,
        revision: cleanWithdrawReply.days[date].revision,
        fingerprint: cleanWithdrawReply.days[date].fingerprint,
      };
    });
    await fns.archiveCudyrHistorySantiago.run({
      data: {
        kind: 'save-verified-context',
        action: 'approve_census',
        schemaVersion: 1,
        policyVersion: 3,
        confirmed: true,
        month: targetMonth,
        expectedRevision: cleanWithdrawReply.reviewRevision,
        expectedMonthRevision: cleanWithdrawReply.revision,
        operationId: 'v3-reapprove-after-withdraw',
        reason: 'Reaprobación oficial 2026-08 tras corrección de día 2 y retiro previo.',
        days: reapproveDays,
      },
      ...context,
    });
    const cleanReapproved = mergeCudyrMonthProjection(
      targetMonth,
      await fns.readCudyrHistorySantiago.run({
        data: { kind: 'month-projection', month: targetMonth, detail: 'control' },
        ...context,
      })
    );
    const warmReapproved = mergeCudyrMonthProjection(
      targetMonth,
      await fns.readCudyrHistorySantiago.run({
        data: {
          kind: 'month-projection',
          month: targetMonth,
          detail: 'control',
          knownDays: Object.fromEntries(reapproveDays.map(d => [d.date, d.revision])),
        },
        ...context,
      }),
      warmAfterWithdraw
    );
    expect(cleanReapproved.officialSnapshot?.version).toBeTruthy();
    expect(warmReapproved.officialSnapshot?.version).toBe(
      cleanReapproved.officialSnapshot?.version
    );
    expect(
      cleanReapproved.coverage.find(d => d.date === '2026-08-02')?.reconstructionApproval
    ).toEqual(warmReapproved.coverage.find(d => d.date === '2026-08-02')?.reconstructionApproval);
  }, 60_000);

  it('discovers legacy historical census sources imported after index creation and settles D on empty post-noon D+1 capture (P1-4, P1-7)', async () => {
    const fns = createFns();
    const ep = 'ep-empty-cap-1';
    const policy = {
      schemaVersion: 2,
      mode: 'preview',
      clinicalBatchMode: 'enforced',
      revision: 1,
    };
    // Seed 2026-10-31 (last night of October) AND 2026-11-01 (next morning in November) with an active authorized run!
    await Promise.all([
      db.doc(`${hospitalPath}/settings/rayenImportPolicy`).set(policy),
      db.doc(`${hospitalPath}/dailyRecords/2026-10-31`).set(makeDailyRecord('2026-10-31', ep)),
      db.doc(`${hospitalPath}/dailyRecords/2026-11-01`).set({
        ...makeDailyRecord('2026-11-01', ep),
        rayenSync: {
          runId: 'run-nov-1',
          at: '2026-11-01T19:00:00.000Z',
          status: 'applied',
        },
        rayenSyncHistory: [
          {
            id: 'run-nov-1',
            sourceDate: '2026-11-01',
            status: 'applied',
            policy,
          },
        ],
      }),
    ]);

    // 1. Materialize October first (no legacy census source yet; 2026-10-31 is pending / missing_eloisa).
    const beforeCap = await fns.readCudyrHistorySantiago.run({
      data: { kind: 'month-projection', month: '2026-10', detail: 'control' },
      ...context,
    });
    expect(beforeCap.days['2026-10-31'].state).toBe('pending');
    expect(beforeCap.days['2026-10-31'].reason).toBe('missing_eloisa');

    // 2. Import a legacy historical census source AFTER cudyrMonths/2026-10 already exists (P1-4)!
    const book = utils.book_new();
    utils.book_append_sheet(
      book,
      utils.aoa_to_sheet([
        ['CENSO DIARIO DE PACIENTES'],
        ['Fecha: 31-10-2026'],
        ['N°', 'NOMBRES Y APELLIDOS', 'ALTA', 'TRASLADO', 'FALLECIDO'],
        [1, 'Paciente Persistencia', 'NO', 'NO', 'NO'],
      ]),
      'Censo'
    );
    await fns.archiveCudyrHistorySantiago.run({
      data: {
        kind: 'import-daily-census-source',
        confirmed: true,
        observedAt: '2026-11-02T18:00:00Z',
        base64: write(book, { bookType: 'biff8', type: 'base64' }),
        source: {
          date: '2026-10-31',
          patients: [
            {
              name: 'Paciente Persistencia',
              discharged: false,
              transferred: false,
              deceased: false,
            },
          ],
        },
      },
      ...context,
    });
    const indexAfterLegacy = (await db.doc(`${hospitalPath}/cudyrMonths/2026-10`).get()).data()!;
    expect(indexAfterLegacy.legacyCensusDates).toContain('2026-10-31');

    const afterLegacy = await fns.readCudyrHistorySantiago.run({
      data: { kind: 'month-projection', month: '2026-10', detail: 'control' },
      ...context,
    });
    const day31Legacy = afterLegacy.changedDays.find(
      (d: { date: string }) => d.date === '2026-10-31'
    );
    expect(day31Legacy?.coverage?.censusVerification?.state).toBe('verified');

    // 3. Archive an EMPTY complete post-noon capture on 2026-11-01 (0 evaluations) -> MUST dirty & settle 2026-10-31 as `conforme`!
    await fns.archiveCudyrHistorySantiago.run({
      data: {
        schemaVersion: 1,
        authorityDate: '2026-11-01',
        runId: 'run-nov-1',
        evaluations: [],
        capture: {
          id: 'cap-empty-nov-0001',
          clinicalEpisodeId: ep,
          sourceRunId: 'run-nov-1',
          observedAt: '2026-11-01T19:00:00.000Z',
          status: 'observed',
          metadataStatus: 'complete',
          part: 0,
          totalParts: 1,
          totalEvaluations: 0,
        },
      },
      ...context,
    });

    const afterEmptyCap = await fns.readCudyrHistorySantiago.run({
      data: { kind: 'month-projection', month: '2026-10', detail: 'control' },
      ...context,
    });
    expect(afterEmptyCap.days['2026-10-31'].state).toBe('conforme');
    expect(afterEmptyCap.days['2026-10-31'].eligible).toBe(1);
    expect(afterEmptyCap.days['2026-10-31'].categorized).toBe(0);
  });
});
