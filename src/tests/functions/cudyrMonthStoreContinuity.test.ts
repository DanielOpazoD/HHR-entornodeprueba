import { createRequire } from 'node:module';
import { gunzipSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { supplementBytes, supplementRequest } from '@/tests/fixtures/cudyrSupplementFixture';
import { createControllableHospital, seedDay } from '@/tests/support/cudyrMonthStoreHospital';

const require = createRequire(import.meta.url);
const { readMonthProjection } = require('../../../functions/lib/cudyr/cudyrMonthStore.js');
const {
  readIndicatorSummary,
  approveCudyrMonthV3InTx,
} = require('../../../functions/lib/cudyr/cudyrMonthQueries.js');
const {
  readMonthIndicesForDatesInTx,
  applyDirtyMarksToMonthsInTx,
} = require('../../../functions/lib/cudyr/cudyrMonthInvalidation.js');
const { saveCudyrExclusion } = require('../../../functions/lib/cudyr/cudyrExclusionStore.js');
const {
  saveCudyrCensusApproval,
} = require('../../../functions/lib/cudyr/cudyrCensusApprovalStore.js');
const {
  readOfficialReport,
  sourceVersion,
} = require('../../../functions/lib/cudyr/cudyrOfficialReportStore.js');
const { saveCudyrSupplement } = require('../../../functions/lib/cudyr/cudyrSupplementStore.js');
const { saveDischargeCorrection } = require('../../../functions/lib/cudyr/cudyrDischargeStore.js');
const {
  createCudyrHistoryFunctions,
} = require('../../../functions/lib/cudyr/cudyrHistoryFunctions.js');
const { createHash } = require('node:crypto');

describe('cudyrMonthStore: continuidad entre noches, evidencia y conflictos entre meses', () => {
  it('isolates day-scoped reconciliation issues, checks mutable stamps in indicator-summary, and uses a fresh clock on retry (P1-H, P1-I, P2-A)', async () => {
    const env = createControllableHospital();
    // P1-H: Day 1 has valid observation & capture; day 2 has a documentary review referencing a missing supplement!
    seedDay(env, '2026-08-01', 'ep-h-1');
    seedDay(env, '2026-08-02', 'ep-h-2');
    env.put('hospitals/hanga_roa/cudyrVerifiedContexts/2026-08', {
      schemaVersion: 1,
      month: '2026-08',
      revision: 1,
      verification: 'reviewed_documentary_context',
      updatedAt: '2026-08-04T10:00:00.000Z',
      reviewedBy: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      files: [],
      reconstructedDays: [],
      entries: [
        {
          date: '2026-08-02',
          reportId: '9'.repeat(64), // missing supplement -> emits day-scoped issue ONLY for 2026-08-02!
          sourceRow: 10,
          clinicalEpisodeId: 'ep-h-2',
          admissionAt: '2026-08-01T10:00:00-06:00',
          dischargeAt: '2026-08-04T10:00:00-06:00',
          modality: 'hospitalizacion',
          group: 'intermedia',
          bedId: 'R1',
          bedName: 'R1',
          document: '11111111-1',
          documentType: 'RUT',
          basis: 'reviewed_documentary_context',
          reason: 'Prueba de aislamiento de incidencia localizada.',
          evidenceHashes: ['a'.repeat(64)],
        },
      ],
    });

    const withIssue = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-04T19:00:00.000Z')
    );
    // Day 2 is pending with its localized issue; day 1 MUST remain unaffected & `conforme`!
    expect(withIssue.days['2026-08-01'].state).toBe('conforme');
    expect(withIssue.days['2026-08-02'].state).toBe('pending');
    expect(
      withIssue.changedDays
        .find((d: { date: string }) => d.date === '2026-08-02')
        ?.issues.some((i: string) => i.includes('2026-08-02'))
    ).toBe(true);
    expect(
      withIssue.changedDays.find((d: { date: string }) => d.date === '2026-08-01')?.issues
    ).toEqual([]);

    // P1-I: Seed full August (days 1..31, with day 31 mutable pending), materialize, then edit day 31 dailyRecord directly!
    for (let d = 3; d <= 31; d += 1) {
      const date = `2026-08-${String(d).padStart(2, '0')}`;
      if (d < 31) {
        seedDay(env, date, 'ep-h-1');
      } else {
        env.put(`hospitals/hanga_roa/dailyRecords/${date}`, {
          date,
          lastUpdated: `${date}T23:00:00.000Z`,
          beds: {
            R1: {
              bedId: 'R1',
              patientName: 'Paciente Mutable 31',
              rut: '44.444.444-4',
              documentType: 'RUT',
              clinicalEpisodeId: 'ep-mut-31',
              bedMode: 'Cama',
              admissionDate: '2026-08-29',
              admissionTime: '08:00',
            },
          },
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
    }
    await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-09-05T19:00:00.000Z')
    );
    // Mutate day 31 dailyRecord WITHOUT touching cudyrMonths/2026-08 -> indicator MUST NOT accept stale ready!
    env.put('hospitals/hanga_roa/dailyRecords/2026-08-31', {
      date: '2026-08-31',
      lastUpdated: '2026-09-06T12:00:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    const indicatorAfterMutate = await readIndicatorSummary(
      env.hospital,
      { throughMonth: '2026-09' },
      new Date('2026-09-06T19:00:00.000Z')
    );
    expect(indicatorAfterMutate.months['2026-08'].state).toBe('missing');

    // P2-A: Fresh clock on retry — capture arrives 1s after attempt 0 started!
    const envClock = createControllableHospital();
    envClock.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      date: '2026-08-01',
      lastUpdated: '2026-08-01T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Reloj',
          rut: '55.555.555-5',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-clock-1',
          bedMode: 'Cama',
          admissionDate: '2026-07-30',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    let currentMs = Date.parse('2026-08-03T18:00:00.000Z');
    envClock.setBeforeNextTx(async () => {
      // 1 second after attempt 0 started, an empty complete capture is archived & bumps monthGuard.
      const receivedAt = new Date(currentMs + 1000).toISOString();
      currentMs += 2000;
      envClock.put('hospitals/hanga_roa/cudyrCaptures/cap-clock-1', {
        schemaVersion: 1,
        id: 'cap-clock-1',
        censusDate: '2026-08-02',
        observationIds: [],
        receivedAt,
        receivedBy: 'nurse@example.com',
        verifiedRunId: 'run-clock',
        captureContexts: [],
        capture: {
          id: 'cap-clock-group-01',
          clinicalEpisodeId: 'ep-clock-1',
          sourceRunId: 'run-clock',
          observedAt: receivedAt,
          status: 'observed',
          metadataStatus: 'complete',
          part: 0,
          totalParts: 1,
          totalEvaluations: 0,
        },
      });
      await envClock.hospital.firestore.runTransaction(async (tx: unknown) => {
        const monthMap = await readMonthIndicesForDatesInTx(tx, envClock.hospital, ['2026-08-01']);
        applyDirtyMarksToMonthsInTx(tx, monthMap, {
          dates: ['2026-08-01'],
          kind: 'archive-cudyr',
          operationId: 'run-clock',
          onlyMutable: true,
        });
      });
    });
    const clockResult = await readMonthProjection(
      envClock.hospital,
      { month: '2026-08', detail: 'control' },
      () => new Date(currentMs)
    );
    expect(clockResult.days['2026-08-01'].state).toBe('conforme');
  });

  it('uses live movements of an edited conforme D+1 neighbor matching a clean rebuild while keeping D+1 frozen (R3-01)', async () => {
    const env = createControllableHospital();
    // D01 mutable/pending (no capture yet); D02 already conforme!
    env.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      date: '2026-08-01',
      lastUpdated: '2026-08-01T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente D1',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-r301',
          bedMode: 'Cama',
          admissionDate: '2026-07-30',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    seedDay(env, '2026-08-02', 'ep-other-d2', 'C2', '2026-08-04T18:00:00.000Z');
    const now = new Date('2026-08-04T19:00:00.000Z');
    const initial = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      now
    );
    expect(initial.days['2026-08-01'].state).toBe('pending');
    expect(initial.days['2026-08-01'].eligible).toBe(1);
    expect(initial.days['2026-08-02'].state).toBe('conforme');
    const d2RevBefore = initial.days['2026-08-02'].revision;
    const d2FpBefore = initial.days['2026-08-02'].fingerprint;

    // Now add a 00:30 discharge for ep-r301 into D02's dailyRecord AND complete D01 capture!
    const d2Orig = env.docs.get('hospitals/hanga_roa/dailyRecords/2026-08-02')!.data;
    env.put('hospitals/hanga_roa/dailyRecords/2026-08-02', {
      ...d2Orig,
      lastUpdated: '2026-08-04T20:00:00.000Z',
      discharges: [
        {
          id: 'dis-r301',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente D1',
          rut: '11.111.111-1',
          time: '00:30',
          movementDate: '2026-08-02',
          clinicalEpisodeId: 'ep-r301',
        },
      ],
    });
    env.put('hospitals/hanga_roa/cudyrCaptures/cap-r301', {
      schemaVersion: 1,
      id: 'cap-r301',
      censusDate: '2026-08-02',
      observationIds: [],
      receivedAt: '2026-08-04T20:01:00.000Z',
      receivedBy: 'nurse@example.com',
      verifiedRunId: 'run-r301',
      captureContexts: [],
      capture: {
        id: 'cap-r301-group',
        clinicalEpisodeId: 'ep-r301',
        sourceRunId: 'run-r301',
        observedAt: '2026-08-04T20:01:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 0,
      },
    });

    const incremental = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-04T20:10:00.000Z')
    );
    const clean = await readMonthProjection(
      env.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-04T20:10:00.000Z')
    );
    expect(incremental.days['2026-08-01'].eligible).toBe(0);
    expect(clean.days['2026-08-01'].eligible).toBe(0);
    expect(incremental.days['2026-08-01'].state).toBe('conforme');
    // D02 stays strictly frozen at its original conforme revision & fingerprint!
    expect(incremental.days['2026-08-02'].revision).toBe(d2RevBefore);
    expect(incremental.days['2026-08-02'].fingerprint).toBe(d2FpBefore);
  });

  it('invalidates continuity-reconstructed D02 when anchor D01 is excluded, matching clean rebuild (R3-03)', async () => {
    const env = createControllableHospital();
    const ep = 'ep-r303-cont';
    const makeAnchor = (date: string) => ({
      date,
      lastUpdated: `${date}T23:00:00.000Z`,
      beds: {
        H1C1: {
          bedId: 'H1C1',
          patientName: 'Paciente Continuidad',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep,
          bedMode: 'Cama',
          admissionDate: '2026-07-28',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env.put('hospitals/hanga_roa/dailyRecords/2026-08-01', makeAnchor('2026-08-01'));
    // D02 intentionally missing (`sin_censo`), reconstructed via documentary context + continuity!
    env.put('hospitals/hanga_roa/dailyRecords/2026-08-03', makeAnchor('2026-08-03'));
    env.put('hospitals/hanga_roa/cudyrVerifiedContexts/2026-08', {
      schemaVersion: 1,
      month: '2026-08',
      revision: 1,
      verification: 'reviewed_documentary_context',
      updatedAt: '2026-08-05T10:00:00.000Z',
      reviewedBy: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      files: [],
      entries: [],
      reconstructedDays: [
        {
          date: '2026-08-02',
          reason: 'Reconstrucción documental de prueba para día intermedio.',
          evidenceHashes: ['a'.repeat(64)],
        },
      ],
    });
    const now = new Date('2026-08-05T19:00:00.000Z');
    const before = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      now
    );
    expect(before.days['2026-08-02'].eligible).toBe(1);

    // Exclude anchor D01 (`not_hospitalized`) -> MUST invalidate continuity-dependent D02!
    await saveCudyrExclusion({
      hospital: env.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        kind: 'save-daily-exclusion',
        schemaVersion: 1,
        confirmed: true,
        date: '2026-08-01',
        clinicalEpisodeId: ep,
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000000303',
        reason: 'not_hospitalized',
        note: 'Paciente no hospitalizado el 01-08',
      },
    });

    const afterIncremental = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      now
    );
    const afterClean = await readMonthProjection(
      env.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      now
    );
    expect(afterIncremental.days['2026-08-02'].eligible).toBe(0);
    expect(afterClean.days['2026-08-02'].eligible).toBe(0);
  });

  it('aborts and retries when an annulment arrives mid-prepare on a conforme+dirty day (R3-04)', async () => {
    const env = createControllableHospital();
    seedDay(env, '2026-08-01', 'ep-r304', 'C2', '2026-08-03T18:00:00.000Z');
    const now = new Date('2026-08-04T19:00:00.000Z');
    const initial = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      now
    );
    expect(initial.days['2026-08-01'].state).toBe('conforme');
    expect(initial.days['2026-08-01'].categorized).toBe(1);

    // Exclude then undo exclusion so 2026-08-01 enters the `conforme + dirty` state!
    await saveCudyrExclusion({
      hospital: env.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        kind: 'save-daily-exclusion',
        schemaVersion: 1,
        confirmed: true,
        date: '2026-08-01',
        clinicalEpisodeId: 'ep-r304',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000030401',
        reason: 'under_eight_hours',
        note: 'Exclusión temporal',
      },
    });
    await readMonthProjection(env.hospital, { month: '2026-08', detail: 'control' }, now);
    await saveCudyrExclusion({
      hospital: env.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        kind: 'save-daily-exclusion',
        schemaVersion: 1,
        confirmed: true,
        date: '2026-08-01',
        clinicalEpisodeId: 'ep-r304',
        expectedRevision: 1,
        operationId: '00000000-0000-4000-8000-000000030402',
        reason: null,
        note: 'Deshacer exclusión',
      },
    });

    // Pause right before publish tx and inject an `onlyMutable: true` annulment for the same day!
    env.setBeforeNextTx(async () => {
      env.put('hospitals/hanga_roa/cudyrHistory/obs-2026-08-01-del', {
        schemaVersion: 1,
        id: 'obs-2026-08-01-del',
        eventKey: 'ev-2026-08-01',
        censusDate: '2026-08-01',
        attributionRule: 'hhr-night-v1',
        firstCapturedAt: '2026-08-04T19:01:00.000Z',
        firstCapturedBy: 'nurse@example.com',
        lastVerifiedAt: '2026-08-04T19:01:00.000Z',
        firstCaptureRunId: 'run-annul',
        lastVerifiedRunId: 'run-annul',
        captureCensusDate: '2026-08-01',
        captureContexts: [],
        evaluation: {
          clinicalEpisodeId: 'ep-r304',
          sourceEvaluationId: 'src-2026-08-01',
          source: 'gestion_camas',
          recordedAt: '2026-08-01T23:15:00-06:00',
          category: 'C2',
          author: 'Enfermera Prueba',
          isDeleted: true,
        },
      });
      await env.hospital.firestore.runTransaction(async (tx: unknown) => {
        const monthMap = await readMonthIndicesForDatesInTx(tx, env.hospital, ['2026-08-01']);
        applyDirtyMarksToMonthsInTx(tx, monthMap, {
          dates: ['2026-08-01'],
          kind: 'archive-cudyr',
          operationId: 'run-annul',
          onlyMutable: true,
          now: '2026-08-04T19:01:00.000Z',
        });
      });
    });

    const afterRace = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-04T19:05:00.000Z')
    );
    const clean = await readMonthProjection(
      env.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-04T19:05:00.000Z')
    );
    expect(afterRace.days['2026-08-01'].categorized).toBe(0);
    expect(clean.days['2026-08-01'].categorized).toBe(0);
  });

  it('detects tampered context.dailyMovements (R3-05) and missing/contradictory evidence across all collections on full read and approval (R3-06)', async () => {
    const env = createControllableHospital();
    for (let d = 1; d <= 30; d += 1) {
      const date = `2026-09-${String(d).padStart(2, '0')}`;
      seedDay(env, date, 'ep-r305', 'C2', '2026-10-05T18:00:00.000Z');
    }
    const octSup = {
      ...supplementRequest(),
      operationId: '00000000-0000-4000-8000-000000030601',
      capture: {
        source: 'extension_monthly_report' as const,
        observedAt: '2026-10-05T18:00:00Z',
      },
    };
    const savedSup = await saveCudyrSupplement({
      hospital: env.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: octSup,
    });

    const base = await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(base.readIncomplete).toBe(false);
    const days = Array.from({ length: 30 }, (_, i) => {
      const date = `2026-09-${String(i + 1).padStart(2, '0')}`;
      return {
        date,
        revision: base.days[date].revision,
        fingerprint: base.days[date].fingerprint,
      };
    });
    const tryApprove = (opId: string) =>
      env.hospital.firestore.runTransaction((tx: unknown) =>
        approveCudyrMonthV3InTx({
          tx,
          hospital: env.hospital,
          input: {
            month: '2026-09',
            days,
            policyVersion: 3,
            expectedRevision: 0,
            expectedMonthRevision: base.revision,
            reason: 'Prueba de integridad completa de contexto y evidencia.',
            operationId: opId,
          },
          reviewRef: env.hospital.collection('cudyrVerifiedContexts').doc('2026-09'),
          auditRef: env.hospital
            .collection('cudyrVerifiedContexts')
            .doc('2026-09')
            .collection('revisions')
            .doc(opId.padEnd(64, '0').slice(0, 64)),
          requestHash: '2'.repeat(64),
          actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
          now: '2026-10-05T20:00:00.000Z',
        })
      );

    // R3-05: Alter ONLY `context.dailyMovements` inside compressed revision doc of 2026-09-02!
    const rev2Path = `hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-02_r${base.days['2026-09-02'].revision}`;
    const origRev2 = env.docs.get(rev2Path)!.data;
    const decoded2 = JSON.parse(gunzipSync(origRev2.payload as Buffer).toString('utf8'));
    decoded2.context = {
      ...(decoded2.context || {}),
      dailyMovements: [
        {
          id: 'tampered-dis',
          section: 'discharges',
          censusDate: '2026-09-02',
          movementDate: '2026-09-02',
          time: '00:30',
          bedId: 'R1',
          clinicalEpisodeId: 'ep-r305',
        },
      ],
    };
    env.put(rev2Path, {
      ...origRev2,
      payload: gzipSync(Buffer.from(JSON.stringify(decoded2), 'utf8')),
    });
    await expect(
      readMonthProjection(
        env.hospital,
        { month: '2026-09', detail: 'full' },
        new Date('2026-10-05T19:00:00.000Z')
      )
    ).rejects.toMatchObject({ code: 'data-loss' });
    await expect(tryApprove('op-r305-tamper-ctx')).rejects.toMatchObject({ code: 'data-loss' });
    env.put(rev2Path, origRev2);

    // R3-06 Variant A: Delete referenced supplement -> full read marks incomplete AND approval fails closed!
    const supPath = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup.id}`;
    const origSup = env.docs.get(supPath)!.data;
    env.del(supPath);
    const fullMissingSup = await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(fullMissingSup.readIncomplete).toBe(true);
    await expect(tryApprove('op-r306-missing-sup')).rejects.toMatchObject({ code: 'data-loss' });
    env.put(supPath, origSup);

    // R3-06 Variant B: Delete referenced observation -> full read marks incomplete AND approval fails closed!
    const obsPath = 'hospitals/hanga_roa/cudyrHistory/obs-2026-09-01';
    const origObs = env.docs.get(obsPath)!.data;
    env.del(obsPath);
    const fullMissingObs = await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(fullMissingObs.readIncomplete).toBe(true);
    await expect(tryApprove('op-r306-missing-obs')).rejects.toMatchObject({ code: 'data-loss' });
    env.put(obsPath, origObs);

    // R3-06 Variant C: Mutate observation category C2 -> A1 keeping same ID -> full read incomplete AND approval fails closed!
    env.put(obsPath, {
      ...origObs,
      evaluation: {
        ...(origObs.evaluation as Record<string, unknown>),
        category: 'A1',
      },
    });
    const fullMutatedObs = await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(fullMutatedObs.readIncomplete).toBe(true);
    await expect(tryApprove('op-r306-mutated-obs')).rejects.toMatchObject({ code: 'data-loss' });
  });

  it('prevents v3 approval from displacing a v2 official report active via unchangedFollowingMorning (R3-09) and passes fresh clock through indicator refresh (extra P2-A)', async () => {
    const env = createControllableHospital();
    for (let d = 1; d <= 30; d += 1) {
      seedDay(
        env,
        `2026-09-${String(d).padStart(2, '0')}`,
        'ep-r309',
        'C2',
        '2026-10-05T18:00:00.000Z'
      );
    }
    const base = await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'control' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    const days = Array.from({ length: 30 }, (_, i) => {
      const date = `2026-09-${String(i + 1).padStart(2, '0')}`;
      return {
        date,
        revision: base.days[date].revision,
        fingerprint: base.days[date].fingerprint,
      };
    });

    // Persist first October supplement BEFORE saving v2 official report.
    const sup1 = {
      ...supplementRequest(),
      operationId: '00000000-0000-4000-8000-000000030901',
      capture: {
        source: 'extension_monthly_report' as const,
        observedAt: '2026-10-05T17:00:00Z',
      },
    };
    const savedSup1 = await saveCudyrSupplement({
      hospital: env.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: sup1,
    });
    const sup1Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup1.id}`;
    env.put(sup1Path, {
      ...env.docs.get(sup1Path)!.data,
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    const v2SourceVersion = await sourceVersion(env.hospital, '2026-09', []);
    env.put('hospitals/hanga_roa/cudyrOfficialReports/2026-09', {
      schemaVersion: 1,
      policyVersion: 2,
      month: '2026-09',
      sourceVersion: v2SourceVersion,
      version: 'a'.repeat(64),
      savedAt: '2026-10-06T00:00:00.000Z',
      episodes: [],
      encoding: 'gzip-base64',
      report: gzipSync(Buffer.from(JSON.stringify({ rows: [], coverage: [] }), 'utf8')).toString(
        'base64'
      ),
    });

    // Add a second October supplement AFTER savedAt with identical Oct 01 morning column!
    const sup2Base = supplementRequest();
    const sup2Report = {
      ...sup2Base.report,
      patients: [
        ...sup2Base.report.patients,
        {
          ...sup2Base.report.patients[0]!,
          sourceRow: 6,
          ordinal: 2,
          patientName: 'Paciente Nuevo Oct',
          document: 'ID-TEST-2',
          days: Array.from({ length: 31 }, (_, i) => ({
            sourceDay: i + 1,
            sourceColumn: i + 12,
            sourceDate: `2026-10-${String(i + 1).padStart(2, '0')}`,
            originalValue: i === 4 ? 'B1' : '',
            category: i === 4 ? 'B1' : null,
            state: i === 4 ? ('category' as const) : ('blank' as const),
          })),
        },
      ],
    };
    const sup2 = {
      ...sup2Base,
      operationId: '00000000-0000-4000-8000-000000030902',
      file: { name: 'synthetic-v2.xls', base64: supplementBytes(sup2Report) },
      report: sup2Report,
      capture: {
        source: 'extension_monthly_report' as const,
        observedAt: '2026-10-07T17:00:00Z',
      },
    };
    const savedSup2 = await saveCudyrSupplement({
      hospital: env.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: sup2,
    });
    const sup2Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup2.id}`;
    env.put(sup2Path, {
      ...env.docs.get(sup2Path)!.data,
      importedAt: '2026-10-07T18:00:00.000Z',
    });

    // readOfficialReport recognizes v2 as active via unchangedFollowingMorning -> v3 approval MUST reject!
    const v2Read = await readOfficialReport(env.hospital, { month: '2026-09' });
    expect(v2Read.state).toBe('ready');
    const latestIndex = env.docs.get('hospitals/hanga_roa/cudyrMonths/2026-09')!.data as {
      revision: number;
    };
    await expect(
      env.hospital.firestore.runTransaction((tx: unknown) =>
        approveCudyrMonthV3InTx({
          tx,
          hospital: env.hospital,
          input: {
            month: '2026-09',
            days,
            policyVersion: 3,
            expectedRevision: 0,
            expectedMonthRevision: latestIndex.revision,
            reason: 'No debe desplazar v2 vigente por primera mañana sin cambios.',
            operationId: 'op-r309-block-v3-001',
          },
          reviewRef: env.hospital.collection('cudyrVerifiedContexts').doc('2026-09'),
          auditRef: env.hospital
            .collection('cudyrVerifiedContexts')
            .doc('2026-09')
            .collection('revisions')
            .doc('9'.repeat(64)),
          requestHash: '8'.repeat(64),
          actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
          now: '2026-10-08T19:00:00.000Z',
        })
      )
    ).rejects.toMatchObject({ code: 'failed-precondition' });

    // Extra P2-A: Indicator refresh retries with a fresh clock when capture arrives during conflict!
    const envInd = createControllableHospital();
    envInd.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      date: '2026-08-01',
      lastUpdated: '2026-08-01T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Indicador',
          rut: '66.666.666-6',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-ind-clock',
          bedMode: 'Cama',
          admissionDate: '2026-07-30',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    envInd.put('hospitals/hanga_roa/dailyRecords/2026-08-02', {
      date: '2026-08-02',
      lastUpdated: '2026-08-02T23:00:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    let indMs = Date.parse('2026-08-03T18:00:00.000Z');
    envInd.setBeforeNextTx(async () => {
      const receivedAt = new Date(indMs + 1000).toISOString();
      indMs += 2000;
      envInd.put('hospitals/hanga_roa/cudyrCaptures/cap-ind-clock', {
        schemaVersion: 1,
        id: 'cap-ind-clock',
        censusDate: '2026-08-02',
        observationIds: [],
        receivedAt,
        receivedBy: 'nurse@example.com',
        verifiedRunId: 'run-ind-clock',
        captureContexts: [],
        capture: {
          id: 'cap-ind-clock-grp',
          clinicalEpisodeId: 'ep-ind-clock',
          sourceRunId: 'run-ind-clock',
          observedAt: receivedAt,
          status: 'observed',
          metadataStatus: 'complete',
          part: 0,
          totalParts: 1,
          totalEvaluations: 0,
        },
      });
      await envInd.hospital.firestore.runTransaction(async (tx: unknown) => {
        const monthMap = await readMonthIndicesForDatesInTx(tx, envInd.hospital, ['2026-08-01']);
        applyDirtyMarksToMonthsInTx(tx, monthMap, {
          dates: ['2026-08-01'],
          kind: 'archive-cudyr',
          operationId: 'run-ind-clock',
          onlyMutable: true,
        });
      });
    });
    const indSummary = await readIndicatorSummary(
      envInd.hospital,
      { throughMonth: '2026-08' },
      () => new Date(indMs)
    );
    expect(indSummary.months['2026-08'].state).toBe('ready');
    expect(indSummary.months['2026-08'].pendingDays).toBe(0);
  });

  it('invalidates first-night recovery when D+1 anchor is excluded (R4-01) and flags cross-month documentary conflict after prior month conforme (R4-02 Half B)', async () => {
    // R4-01: First night 2026-10-01 recovered from census 2026-10-02 + Oct XLS cell 2026-10-02!
    const env = createControllableHospital();
    const ep = 'ep-r401-first-night';
    env.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T23:00:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    env.put('hospitals/hanga_roa/dailyRecords/2026-10-02', {
      date: '2026-10-02',
      lastUpdated: '2026-10-02T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Primera Noche',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep,
          bedMode: 'Cama',
          admissionDate: '2026-10-01',
          admissionTime: '10:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const supBase = supplementRequest();
    const supReport = {
      ...supBase.report,
      patients: [
        {
          ...supBase.report.patients[0]!,
          patientName: 'Paciente Primera Noche',
          document: '11111111-1',
          days: Array.from({ length: 31 }, (_, i) => ({
            sourceDay: i + 1,
            sourceColumn: i + 12,
            sourceDate: `2026-10-${String(i + 1).padStart(2, '0')}`,
            originalValue: i === 1 ? 'C2' : '',
            category: i === 1 ? 'C2' : null,
            state: i === 1 ? ('category' as const) : ('blank' as const),
          })),
        },
      ],
    };
    const savedR401Sup = await saveCudyrSupplement({
      hospital: env.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        ...supBase,
        operationId: '00000000-0000-4000-8000-000000040101',
        file: { name: 'r401.xls', base64: supplementBytes(supReport) },
        report: supReport,
        capture: { source: 'extension_monthly_report', observedAt: '2026-10-05T18:00:00Z' },
      },
    });
    const r401SupPath = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedR401Sup.id}`;
    env.put(r401SupPath, {
      ...env.docs.get(r401SupPath)!.data,
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    const now = new Date('2026-10-05T19:00:00.000Z');
    const before = await readMonthProjection(
      env.hospital,
      { month: '2026-10', detail: 'control' },
      now
    );
    expect(before.days['2026-10-01'].eligible).toBe(1);
    expect(before.days['2026-10-01'].categorized).toBe(1);
    expect(before.days['2026-10-01'].state).toBe('conforme');

    // Exclude anchor 2026-10-02 (`not_hospitalized`) -> 2026-10-01 MUST recalculate to match clean rebuild!
    await saveCudyrExclusion({
      hospital: env.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        kind: 'save-daily-exclusion',
        schemaVersion: 1,
        confirmed: true,
        date: '2026-10-02',
        clinicalEpisodeId: ep,
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000040102',
        reason: 'not_hospitalized',
        note: 'Exclusión de ancla de primera noche',
      },
    });
    const afterInc = await readMonthProjection(
      env.hospital,
      { month: '2026-10', detail: 'control' },
      now
    );
    const afterClean = await readMonthProjection(
      env.cloneCleanSources().hospital,
      { month: '2026-10', detail: 'control' },
      now
    );
    expect(afterInc.days['2026-10-01'].eligible).toBe(0);
    expect(afterClean.days['2026-10-01'].eligible).toBe(0);
    expect(afterInc.days['2026-10-01'].state).toBe(afterClean.days['2026-10-01'].state);

    // R4-02 Half B: Sep 30 materialized `conforme` via Oct 01 XLS (no time), THEN Oct 01 20:15 arrives!
    const envCross = createControllableHospital();
    const epCross = 'ep-r402-cross';
    const mkCrossRecord = (date: string) => ({
      date,
      lastUpdated: `${date}T23:00:00.000Z`,
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Frontera Conflicto',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: epCross,
          bedMode: 'Cama',
          admissionDate: '2026-09-28',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    envCross.put('hospitals/hanga_roa/dailyRecords/2026-09-30', mkCrossRecord('2026-09-30'));
    envCross.put('hospitals/hanga_roa/dailyRecords/2026-10-01', mkCrossRecord('2026-10-01'));
    const octSupBase = supplementRequest();
    const octSupReport = {
      ...octSupBase.report,
      patients: [
        {
          ...octSupBase.report.patients[0]!,
          patientName: 'Paciente Frontera Conflicto',
          document: '11111111-1',
          days: Array.from({ length: 31 }, (_, i) => ({
            sourceDay: i + 1,
            sourceColumn: i + 12,
            sourceDate: `2026-10-${String(i + 1).padStart(2, '0')}`,
            originalValue: i === 0 ? 'C2' : '',
            category: i === 0 ? 'C2' : null,
            state: i === 0 ? ('category' as const) : ('blank' as const),
          })),
        },
      ],
    };
    const savedR402Sup = await saveCudyrSupplement({
      hospital: envCross.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        envCross.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        ...octSupBase,
        operationId: '00000000-0000-4000-8000-000000040201',
        file: { name: 'r402-oct.xls', base64: supplementBytes(octSupReport) },
        report: octSupReport,
        capture: { source: 'extension_monthly_report', observedAt: '2026-10-05T18:00:00Z' },
      },
    });
    const r402SupPath = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedR402Sup.id}`;
    envCross.put(r402SupPath, {
      ...envCross.docs.get(r402SupPath)!.data,
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    // 1. Materialize September FIRST -> 2026-09-30 becomes `conforme` with C2 from Oct 01 XLS!
    const sep = await readMonthProjection(
      envCross.hospital,
      { month: '2026-09', detail: 'control' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(sep.days['2026-09-30'].state).toBe('conforme');
    expect(sep.days['2026-09-30'].categorized).toBe(1);
    const sep30Rev = sep.days['2026-09-30'].revision;

    // 2. Now Oct 01 20:15 evening observation arrives AFTER Sep 30 is already conforme!
    envCross.put('hospitals/hanga_roa/cudyrHistory/obs-oct01-late-eve', {
      schemaVersion: 1,
      id: 'obs-oct01-late-eve',
      eventKey: 'ev-oct01-late-eve',
      censusDate: '2026-10-01',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-10-06T10:00:00.000Z',
      lastVerifiedAt: '2026-10-06T10:00:00.000Z',
      firstCapturedBy: 'nurse@example.com',
      firstCaptureRunId: 'run-late',
      lastVerifiedRunId: 'run-late',
      captureCensusDate: '2026-10-01',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: epCross,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-oct01-late',
        category: 'C2',
        recordedAt: '2026-10-01T20:15:00-05:00',
        author: 'Enf Turno',
      },
    });
    const oct = await readMonthProjection(
      envCross.hospital,
      { month: '2026-10', detail: 'control' },
      new Date('2026-10-06T19:00:00.000Z')
    );
    // Sep 30 stays immutable, while Oct 01 flags cross-month conflict (`pending / identity_conflict`, `categorized: 0`, `approvable: false`)!
    expect(
      (
        envCross.docs.get('hospitals/hanga_roa/cudyrMonths/2026-09')!.data as {
          days: Record<string, { revision: number }>;
        }
      ).days['2026-09-30'].revision
    ).toBe(sep30Rev);
    expect(oct.days['2026-10-01'].categorized).toBe(0);
    expect(oct.days['2026-10-01'].state).toBe('pending');
    expect(oct.days['2026-10-01'].reason).toBe('identity_conflict');
    expect(oct.days['2026-10-01'].approvable).toBe(false);
  });

  it('rejects altered capture metadataStatus, stripped observation fields (R4-03), and deleted nextDayObservations (R4-04) on full read and approval', async () => {
    const env = createControllableHospital();
    for (let d = 1; d <= 30; d += 1) {
      seedDay(
        env,
        `2026-09-${String(d).padStart(2, '0')}`,
        'ep-r403',
        'C2',
        '2026-10-05T18:00:00.000Z'
      );
    }
    // Add an Oct 01 nextDayObservation referenced by Sep 30 (R4-04)!
    env.put('hospitals/hanga_roa/cudyrHistory/obs-2026-10-01-next', {
      schemaVersion: 1,
      id: 'obs-2026-10-01-next',
      eventKey: 'ev-2026-10-01-next',
      censusDate: '2026-10-01',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-10-02T10:00:00.000Z',
      lastVerifiedAt: '2026-10-02T10:00:00.000Z',
      firstCapturedBy: 'nurse@example.com',
      firstCaptureRunId: 'run-next',
      lastVerifiedRunId: 'run-next',
      captureCensusDate: '2026-10-01',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: 'ep-r403',
        source: 'gestion_camas',
        sourceEvaluationId: 'src-next-oct1',
        category: 'C2',
        recordedAt: '2026-10-01T20:15:00-05:00',
        author: 'Enf',
      },
    });
    const base = await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(base.readIncomplete).toBe(false);
    const days = Array.from({ length: 30 }, (_, i) => {
      const date = `2026-09-${String(i + 1).padStart(2, '0')}`;
      return {
        date,
        revision: base.days[date].revision,
        fingerprint: base.days[date].fingerprint,
      };
    });
    const tryApprove = (opId: string) =>
      env.hospital.firestore.runTransaction((tx: unknown) =>
        approveCudyrMonthV3InTx({
          tx,
          hospital: env.hospital,
          input: {
            month: '2026-09',
            days,
            policyVersion: 3,
            expectedRevision: 0,
            expectedMonthRevision: base.revision,
            reason: 'Prueba de digest de evidencia R4-03 y R4-04.',
            operationId: opId,
          },
          reviewRef: env.hospital.collection('cudyrVerifiedContexts').doc('2026-09'),
          auditRef: env.hospital
            .collection('cudyrVerifiedContexts')
            .doc('2026-09')
            .collection('revisions')
            .doc(opId.padEnd(64, '0').slice(0, 64)),
          requestHash: '3'.repeat(64),
          actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
          now: '2026-10-05T20:00:00.000Z',
        })
      );

    // R4-03 Variant 1: Mutate capture `metadataStatus` complete -> partial!
    const capPath = 'hospitals/hanga_roa/cudyrCaptures/cap-2026-09-01';
    const origCap = env.docs.get(capPath)!.data;
    env.put(capPath, {
      ...origCap,
      capture: { ...(origCap.capture as Record<string, unknown>), metadataStatus: 'partial' },
    });
    const fullCapMut = await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(fullCapMut.readIncomplete).toBe(true);
    await expect(tryApprove('op-r403-cap-partial')).rejects.toMatchObject({ code: 'data-loss' });
    env.put(capPath, origCap);

    // R4-03 Variant 2: Strip `recordedAt` and `sourceEvaluationId` from persisted observation!
    const obsPath = 'hospitals/hanga_roa/cudyrHistory/obs-2026-09-01';
    const origObs = env.docs.get(obsPath)!.data;
    const strippedEval = { ...(origObs.evaluation as Record<string, unknown>) };
    delete strippedEval.recordedAt;
    delete strippedEval.sourceEvaluationId;
    env.put(obsPath, { ...origObs, evaluation: strippedEval });
    const fullObsStrip = await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(fullObsStrip.readIncomplete).toBe(true);
    await expect(tryApprove('op-r403-obs-strip')).rejects.toMatchObject({ code: 'data-loss' });
    env.put(obsPath, origObs);

    // R4-04: Delete nextDayObservation (`2026-10-01`) referenced by Sep 30!
    const nextObsPath = 'hospitals/hanga_roa/cudyrHistory/obs-2026-10-01-next';
    env.del(nextObsPath);
    const fullMissingNext = await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(fullMissingNext.readIncomplete).toBe(true);
    await expect(tryApprove('op-r404-missing-next')).rejects.toMatchObject({ code: 'data-loss' });
  });

  it('invalidates prior month via capture sourcePlacements during first materialization (R4-05) and propagates earlier discharges to sibling mutable days (R4-06)', async () => {
    // R4-05: First materialization of August paused mid-prepare while a Sept 02 capture with 0
    // evaluations and a CMA sourcePlacement covering Aug 30 commits via real archive handler!
    const env = createControllableHospital();
    const ep = 'ep-r405-cma';
    const policy = {
      schemaVersion: 2,
      mode: 'preview',
      clinicalBatchMode: 'enforced',
      revision: 1,
    };
    env.put('hospitals/hanga_roa/settings/rayenImportPolicy', policy);
    env.put('hospitals/hanga_roa/dailyRecords/2026-08-30', {
      date: '2026-08-30',
      lastUpdated: '2026-08-30T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente CMA Retro',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep,
          bedMode: 'Cama',
          admissionDate: '2026-08-29',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env.put('hospitals/hanga_roa/dailyRecords/2026-09-02', {
      date: '2026-09-02',
      lastUpdated: '2026-09-02T19:00:00.000Z',
      rayenSync: { runId: 'run-r405', at: '2026-09-02T19:00:00.000Z', status: 'applied' },
      rayenSyncHistory: [{ id: 'run-r405', sourceDate: '2026-09-02', status: 'applied', policy }],
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente CMA Retro',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep,
          bedMode: 'Cama',
          admissionDate: '2026-08-29',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const fns = createCudyrHistoryFunctions({
      firestore: env.hospital.firestore,
      resolveRoleForEmail: async () => 'nurse_hospital',
      hasCallableClinicalAccess: async () => true,
    });
    env.setBeforeNextTx(async () => {
      await fns.archiveCudyrHistorySantiago.run({
        data: {
          schemaVersion: 1,
          authorityDate: '2026-09-02',
          runId: 'run-r405',
          evaluations: [],
          capture: {
            id: 'cap-r405-group-0001',
            clinicalEpisodeId: ep,
            sourceRunId: 'run-r405',
            observedAt: '2026-09-02T19:00:00.000Z',
            status: 'not_observed',
            metadataStatus: 'complete',
            part: 0,
            totalParts: 1,
            totalEvaluations: 0,
            sourcePlacements: [
              {
                clinicalEpisodeId: ep,
                sourceMappingId: 'map-cma-1',
                sourceBedId: 'CMA1',
                sourceBedLabel: 'CMA 1',
                sourceDepartmentId: 'dep-cma',
                sourceDepartmentLabel: 'CMA',
                sourceVersion: 'v1',
                sourceStartAt: '2026-08-30T15:00:00-06:00',
                sourceEndAt: '2026-08-31T08:00:00-06:00',
                currentAssignment: false,
                isDeleted: false,
                bedId: 'CMA1',
                modality: 'cma',
              },
            ],
          },
        },
        auth: { uid: 'u1', token: { email: 'n@example.com', name: 'Nurse' } },
      });
    });
    const augResult = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-09-03T19:00:00.000Z')
    );
    const augClean = await readMonthProjection(
      env.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-09-03T19:00:00.000Z')
    );
    expect(augResult.days['2026-08-30'].eligible).toBe(0);
    expect(augClean.days['2026-08-30'].eligible).toBe(0);

    // R4-06: Two pending days share an episode; adding a 17:15 discharge on D01 MUST invalidate D02!
    const envDis = createControllableHospital();
    const epDis = 'ep-r406-dis';
    const mkPendingRec = (date: string) => ({
      date,
      lastUpdated: `${date}T23:00:00.000Z`,
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Alta D1',
          rut: '22.222.222-2',
          documentType: 'RUT',
          clinicalEpisodeId: epDis,
          bedMode: 'Cama',
          admissionDate: '2026-07-28',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    envDis.put('hospitals/hanga_roa/dailyRecords/2026-08-01', mkPendingRec('2026-08-01'));
    envDis.put('hospitals/hanga_roa/dailyRecords/2026-08-02', mkPendingRec('2026-08-02'));
    const nowDis = new Date('2026-08-04T19:00:00.000Z');
    const initDis = await readMonthProjection(
      envDis.hospital,
      { month: '2026-08', detail: 'control' },
      nowDis
    );
    expect(initDis.days['2026-08-01'].eligible).toBe(1);
    expect(initDis.days['2026-08-02'].eligible).toBe(1);

    // Add 17:15 discharge to D01 ONLY (D02 dailyRecord untouched!)
    envDis.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      ...mkPendingRec('2026-08-01'),
      lastUpdated: '2026-08-04T20:00:00.000Z',
      discharges: [
        {
          id: 'dis-d1-1715',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente Alta D1',
          rut: '22.222.222-2',
          time: '17:15',
          movementDate: '2026-08-01',
          clinicalEpisodeId: epDis,
        },
      ],
    });
    const afterDis = await readMonthProjection(
      envDis.hospital,
      { month: '2026-08', detail: 'control' },
      nowDis
    );
    const cleanDis = await readMonthProjection(
      envDis.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      nowDis
    );
    expect(afterDis.days['2026-08-02'].eligible).toBe(0);
    expect(cleanDis.days['2026-08-02'].eligible).toBe(0);
    expect(afterDis.days['2026-08-02'].state).toBe('conforme');
  });

  it('clears per-day v3 approvals on subsequent v2 approval (R4-10), checks mutable continuity anchors in indicator (R4-11), and guards frozen anchor TOCTOU (R4-12)', async () => {
    // R4-10: Approve September under v3, then commit a valid v2 approval -> 0 days retain v3 `approved`!
    const envV2 = createControllableHospital();
    for (let d = 1; d <= 30; d += 1) {
      seedDay(
        envV2,
        `2026-09-${String(d).padStart(2, '0')}`,
        'ep-r410',
        'C2',
        '2026-10-05T18:00:00.000Z'
      );
    }
    const baseV3 = await readMonthProjection(
      envV2.hospital,
      { month: '2026-09', detail: 'control' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    const v3Days = Array.from({ length: 30 }, (_, i) => {
      const date = `2026-09-${String(i + 1).padStart(2, '0')}`;
      return {
        date,
        revision: baseV3.days[date].revision,
        fingerprint: baseV3.days[date].fingerprint,
      };
    });
    await envV2.hospital.firestore.runTransaction((tx: unknown) =>
      approveCudyrMonthV3InTx({
        tx,
        hospital: envV2.hospital,
        input: {
          month: '2026-09',
          days: v3Days,
          policyVersion: 3,
          expectedRevision: 0,
          expectedMonthRevision: baseV3.revision,
          reason: 'Cierre v3 inicial para probar transición coherente.',
          operationId: 'op-r410-v3-initial-01',
        },
        reviewRef: envV2.hospital.collection('cudyrVerifiedContexts').doc('2026-09'),
        auditRef: envV2.hospital
          .collection('cudyrVerifiedContexts')
          .doc('2026-09')
          .collection('revisions')
          .doc('7'.repeat(64)),
        requestHash: '6'.repeat(64),
        actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
        now: '2026-10-05T20:00:00.000Z',
      })
    );
    await saveCudyrCensusApproval({
      hospital: envV2.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        envV2.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        schemaVersion: 1,
        action: 'approve_census',
        confirmed: true,
        policyVersion: 2,
        month: '2026-09',
        expectedRevision: 1,
        operationId: 'op-r410-v2-subsequent1',
        reason: 'Aprobación v2 posterior que debe limpiar marcas v3.',
        days: Array.from({ length: 30 }, (_, i) => ({
          date: `2026-09-${String(i + 1).padStart(2, '0')}`,
          fingerprint: 'f'.repeat(64),
        })),
      },
    });
    const afterV2 = await readMonthProjection(
      envV2.hospital,
      { month: '2026-09', detail: 'control' },
      new Date('2026-10-05T21:00:00.000Z')
    );
    expect(afterV2.official).toBeUndefined();
    expect(
      Object.values(afterV2.days as Record<string, { approved?: unknown }>).every(d => !d.approved)
    ).toBe(true);

    // R4-11: Continuity D01..D04 where D04 is today (open/mutable); mutating D04 invalidates indicator!
    const envInd = createControllableHospital();
    const epInd = 'ep-r411-cont';
    const mkAnchorRec = (date: string) => ({
      date,
      lastUpdated: `${date}T23:00:00.000Z`,
      beds: {
        H1C1: {
          bedId: 'H1C1',
          patientName: 'Paciente Ancla D4',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: epInd,
          bedMode: 'Cama',
          admissionDate: '2026-07-28',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    envInd.put('hospitals/hanga_roa/dailyRecords/2026-08-01', mkAnchorRec('2026-08-01'));
    // D02 & D03 missing -> reconstructed by continuity between D01 & D04!
    envInd.put('hospitals/hanga_roa/dailyRecords/2026-08-04', mkAnchorRec('2026-08-04'));
    const nowR411 = new Date('2026-08-04T19:00:00.000Z'); // today = 08-04, yesterday = 08-03
    const initR411 = await readMonthProjection(
      envInd.hospital,
      { month: '2026-08', detail: 'control' },
      nowR411
    );
    expect(initR411.days['2026-08-02'].eligible).toBe(1);
    expect(initR411.days['2026-08-03'].eligible).toBe(1);
    // Remove patient from D04 (today!) directly in Firestore -> indicator MUST refresh and return 1 eligible (D01 only)!
    envInd.put('hospitals/hanga_roa/dailyRecords/2026-08-04', {
      date: '2026-08-04',
      lastUpdated: '2026-08-04T19:30:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    const indR411 = await readIndicatorSummary(
      envInd.hospital,
      { throughMonth: '2026-08' },
      nowR411
    );
    const cleanInd = await readIndicatorSummary(
      envInd.cloneCleanSources().hospital,
      { throughMonth: '2026-08' },
      nowR411
    );
    expect(indR411.months['2026-08'].eligible).toBe(cleanInd.months['2026-08'].eligible);
    expect(indR411.months['2026-08'].eligible).toBe(1);

    // R4-12: Mutating mutable anchor D01 between initial stamp check and publish tx of D02 aborts & retries!
    const envToctou = createControllableHospital();
    const epToctou = 'ep-r412-toctou';
    const mkT = (date: string) => ({
      date,
      lastUpdated: `${date}T23:00:00.000Z`,
      beds: {
        H1C1: {
          bedId: 'H1C1',
          patientName: 'Paciente TOCTOU',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: epToctou,
          bedMode: 'Cama',
          admissionDate: '2026-07-28',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    envToctou.put('hospitals/hanga_roa/dailyRecords/2026-08-01', mkT('2026-08-01'));
    envToctou.put('hospitals/hanga_roa/dailyRecords/2026-08-03', mkT('2026-08-03'));
    const nowT = new Date('2026-08-05T19:00:00.000Z');
    await readMonthProjection(envToctou.hospital, { month: '2026-08', detail: 'control' }, nowT);
    // Mark ONLY D02 dirty so D01 stays frozen on initial check; then mutate D01 right before publish tx!
    const tIdx = envToctou.docs.get('hospitals/hanga_roa/cudyrMonths/2026-08')!.data as {
      days: Record<string, Record<string, unknown>>;
    };
    tIdx.days['2026-08-02'].dirty = { kind: 'manual', operationId: 'op-t', at: nowT.toISOString() };
    envToctou.setBeforeNextTx(async () => {
      envToctou.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
        date: '2026-08-01',
        lastUpdated: '2026-08-05T19:10:00.000Z',
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
    });
    const afterT = await readMonthProjection(
      envToctou.hospital,
      { month: '2026-08', detail: 'control' },
      nowT
    );
    const cleanT = await readMonthProjection(
      envToctou.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      nowT
    );
    expect(afterT.days['2026-08-02'].eligible).toBe(0);
    expect(cleanT.days['2026-08-02'].eligible).toBe(0);
  });

  it('catches discordant-category cross-month conflicts (R5-01), intra-month conflicts (R5-02), and clears conflict when predecessor is revised (R5-12)', async () => {
    // R5-01 & R5-12: Sep 30 conforme with Oct 01 XLS C2, then Oct 01 receives 20:15 observation B2!
    const env = createControllableHospital();
    const ep = 'ep-r501-discord';
    const mkRec = (date: string) => ({
      date,
      lastUpdated: `${date}T23:00:00.000Z`,
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Discordante',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep,
          bedMode: 'Cama',
          admissionDate: '2026-09-28',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env.put('hospitals/hanga_roa/dailyRecords/2026-09-30', mkRec('2026-09-30'));
    env.put('hospitals/hanga_roa/dailyRecords/2026-10-01', mkRec('2026-10-01'));
    const octSupBase = supplementRequest();
    const octSupReport = {
      ...octSupBase.report,
      patients: [
        {
          ...octSupBase.report.patients[0]!,
          patientName: 'Paciente Discordante',
          document: '11111111-1',
          days: Array.from({ length: 31 }, (_, i) => ({
            sourceDay: i + 1,
            sourceColumn: i + 12,
            sourceDate: `2026-10-${String(i + 1).padStart(2, '0')}`,
            originalValue: i === 0 ? 'C2' : '',
            category: i === 0 ? 'C2' : null,
            state: i === 0 ? ('category' as const) : ('blank' as const),
          })),
        },
      ],
    };
    const savedSup = await saveCudyrSupplement({
      hospital: env.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        ...octSupBase,
        operationId: '00000000-0000-4000-8000-000000050101',
        file: { name: 'r501-oct.xls', base64: supplementBytes(octSupReport) },
        report: octSupReport,
        capture: { source: 'extension_monthly_report', observedAt: '2026-10-05T18:00:00Z' },
      },
    });
    const supPath = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup.id}`;
    env.put(supPath, { ...env.docs.get(supPath)!.data, importedAt: '2026-10-05T18:00:00.000Z' });

    const sep = await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'control' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(sep.days['2026-09-30'].state).toBe('conforme');
    expect(sep.days['2026-09-30'].categorized).toBe(1);

    // Oct 01 receives 20:15 evening observation with DISCORDANT category B2 (XLS has C2 -> monthly replacement clears recordedAt!)
    env.put('hospitals/hanga_roa/cudyrHistory/obs-oct01-b2', {
      schemaVersion: 1,
      id: 'obs-oct01-b2',
      eventKey: 'ev-oct01-b2',
      censusDate: '2026-10-01',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-10-06T10:00:00.000Z',
      lastVerifiedAt: '2026-10-06T10:00:00.000Z',
      firstCapturedBy: 'nurse@example.com',
      firstCaptureRunId: 'run-b2',
      lastVerifiedRunId: 'run-b2',
      captureCensusDate: '2026-10-01',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: ep,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-oct01-b2',
        category: 'B2',
        recordedAt: '2026-10-01T20:15:00-05:00',
        author: 'Enf',
      },
    });
    const octConflict = await readMonthProjection(
      env.hospital,
      { month: '2026-10', detail: 'control' },
      new Date('2026-10-06T19:00:00.000Z')
    );
    expect(octConflict.days['2026-10-01'].categorized).toBe(0);
    expect(octConflict.days['2026-10-01'].state).toBe('pending');
    expect(octConflict.days['2026-10-01'].reason).toBe('identity_conflict');

    // R5-12: Resolve Sep 30 via exclusion -> re-reading Sep & Oct MUST automatically clear Oct 01 conflict!
    await saveCudyrExclusion({
      hospital: env.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        kind: 'save-daily-exclusion',
        schemaVersion: 1,
        confirmed: true,
        date: '2026-09-30',
        clinicalEpisodeId: ep,
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000051201',
        reason: 'not_hospitalized',
        note: 'Resolver atribución previa del 30-09',
      },
    });
    await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'control' },
      new Date('2026-10-06T19:00:00.000Z')
    );
    const octResolved = await readMonthProjection(
      env.hospital,
      { month: '2026-10', detail: 'control' },
      new Date('2026-10-06T19:00:00.000Z')
    );
    expect(octResolved.days['2026-10-01'].state).toBe('conforme');
    expect(octResolved.days['2026-10-01'].categorized).toBe(1);
    expect(octResolved.days['2026-10-01'].approvable).toBe(true);

    // R5-02: Intra-month consecutive nights (01/10 conforme via 02/10 XLS while 02/10 open -> 02/10 gets 20:15 obs!)
    const envIntra = createControllableHospital();
    const epIntra = 'ep-r502-intra';
    envIntra.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      ...mkRec('2026-10-01'),
      beds: { R1: { ...mkRec('2026-10-01').beds.R1, clinicalEpisodeId: epIntra } },
    });
    envIntra.put('hospitals/hanga_roa/dailyRecords/2026-10-02', {
      ...mkRec('2026-10-02'),
      beds: { R1: { ...mkRec('2026-10-02').beds.R1, clinicalEpisodeId: epIntra } },
    });
    const intraSupReport = {
      ...octSupBase.report,
      patients: [
        {
          ...octSupBase.report.patients[0]!,
          patientName: 'Paciente Discordante',
          document: '11111111-1',
          days: Array.from({ length: 31 }, (_, i) => ({
            sourceDay: i + 1,
            sourceColumn: i + 12,
            sourceDate: `2026-10-${String(i + 1).padStart(2, '0')}`,
            originalValue: i === 1 ? 'C2' : '',
            category: i === 1 ? 'C2' : null,
            state: i === 1 ? ('category' as const) : ('blank' as const),
          })),
        },
      ],
    };
    const savedIntra = await saveCudyrSupplement({
      hospital: envIntra.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        envIntra.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        ...octSupBase,
        operationId: '00000000-0000-4000-8000-000000050201',
        file: { name: 'r502-oct.xls', base64: supplementBytes(intraSupReport) },
        report: intraSupReport,
        capture: { source: 'extension_monthly_report', observedAt: '2026-10-02T19:00:00Z' },
      },
    });
    const intraSupPath = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedIntra.id}`;
    envIntra.put(intraSupPath, {
      ...envIntra.docs.get(intraSupPath)!.data,
      importedAt: '2026-10-02T19:00:00.000Z',
    });
    // At 2026-10-02T19:30Z: 01/10 is closed (conforme with C2 from 02/10 XLS), 02/10 is still open!
    const day1Settled = await readMonthProjection(
      envIntra.hospital,
      { month: '2026-10', detail: 'control' },
      new Date('2026-10-02T19:30:00.000Z')
    );
    expect(day1Settled.days['2026-10-01'].state).toBe('conforme');
    expect(day1Settled.days['2026-10-01'].categorized).toBe(1);
    expect(day1Settled.days['2026-10-02'].state).toBe('open');

    // Now 02/10 receives a 20:15 evening observation and closes -> 01/10 stays frozen, 02/10 flags conflict (total 1, NOT 2)!
    envIntra.put('hospitals/hanga_roa/cudyrHistory/obs-oct02-eve', {
      schemaVersion: 1,
      id: 'obs-oct02-eve',
      eventKey: 'ev-oct02-eve',
      censusDate: '2026-10-02',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-10-03T18:00:00.000Z',
      lastVerifiedAt: '2026-10-03T18:00:00.000Z',
      firstCapturedBy: 'nurse@example.com',
      firstCaptureRunId: 'run-oct02',
      lastVerifiedRunId: 'run-oct02',
      captureCensusDate: '2026-10-02',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: epIntra,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-oct02-eve',
        category: 'C2',
        recordedAt: '2026-10-02T20:15:00-05:00',
        author: 'Enf',
      },
    });
    const afterDay2 = await readMonthProjection(
      envIntra.hospital,
      { month: '2026-10', detail: 'control' },
      new Date('2026-10-04T19:00:00.000Z')
    );
    expect(afterDay2.days['2026-10-01'].categorized).toBe(1);
    expect(afterDay2.days['2026-10-02'].categorized).toBe(0);
    expect(afterDay2.days['2026-10-02'].state).toBe('pending');
    expect(afterDay2.days['2026-10-02'].reason).toBe('identity_conflict');
  });

  it('catches altered capture receivedAt (R5-03), cross-day digest override (R5-04), and deleted foreign-episode nextDayObservation matched by RUT (R5-05)', async () => {
    const env = createControllableHospital();
    for (let d = 1; d <= 29; d += 1) {
      seedDay(
        env,
        `2026-09-${String(d).padStart(2, '0')}`,
        'ep-r503',
        'C2',
        '2026-10-05T18:00:00.000Z'
      );
    }
    // Day 30 starts pending (no capture yet) so we can test R5-04 rematerialization!
    env.put('hospitals/hanga_roa/dailyRecords/2026-09-30', {
      date: '2026-09-30',
      lastUpdated: '2026-09-30T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Concurrencia',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-r503',
          bedMode: 'Cama',
          admissionDate: '2026-08-01',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    // R5-05: Foreign episode on Oct 01 with SAME RUT in captureContexts!
    env.put('hospitals/hanga_roa/cudyrHistory/obs-oct01-foreign-ep', {
      schemaVersion: 1,
      id: 'obs-oct01-foreign-ep',
      eventKey: 'ev-oct01-foreign-ep',
      censusDate: '2026-10-01',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-10-02T10:00:00.000Z',
      lastVerifiedAt: '2026-10-02T10:00:00.000Z',
      firstCapturedBy: 'nurse@example.com',
      firstCaptureRunId: 'run-f',
      lastVerifiedRunId: 'run-f',
      captureCensusDate: '2026-10-01',
      captureContexts: [
        {
          clinicalEpisodeId: 'ep-different-stay',
          section: 'census',
          bedId: 'R1',
          patientName: 'Paciente Concurrencia',
          rut: '11.111.111-1',
        },
      ],
      evaluation: {
        clinicalEpisodeId: 'ep-different-stay',
        source: 'gestion_camas',
        sourceEvaluationId: 'src-foreign-ep',
        category: 'C2',
        recordedAt: '2026-10-01T20:15:00-05:00',
        author: 'Enf',
      },
    });

    await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'control' },
      new Date('2026-10-05T19:00:00.000Z')
    );

    // R5-04: Tamper day 1 capture `metadataStatus` BEFORE day 30 completes and rematerializes!
    const cap1Path = 'hospitals/hanga_roa/cudyrCaptures/cap-2026-09-01';
    const origCap1 = env.docs.get(cap1Path)!.data;
    env.put(cap1Path, {
      ...origCap1,
      capture: { ...(origCap1.capture as Record<string, unknown>), metadataStatus: 'partial' },
    });
    // Now complete day 30 so day 30 rematerializes and hashes the ALREADY-tampered cap-2026-09-01!
    seedDay(env, '2026-09-30', 'ep-r503', 'C2', '2026-10-05T18:00:00.000Z');
    const afterDay30 = await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(afterDay30.readIncomplete).toBe(true);
    const days = Array.from({ length: 30 }, (_, i) => {
      const date = `2026-09-${String(i + 1).padStart(2, '0')}`;
      return {
        date,
        revision: afterDay30.days[date].revision,
        fingerprint: afterDay30.days[date].fingerprint,
      };
    });
    const tryApprove = (opId: string) =>
      env.hospital.firestore.runTransaction((tx: unknown) =>
        approveCudyrMonthV3InTx({
          tx,
          hospital: env.hospital,
          input: {
            month: '2026-09',
            days,
            policyVersion: 3,
            expectedRevision: 0,
            expectedMonthRevision: afterDay30.revision,
            reason: 'Prueba de integridad R5-03, R5-04 y R5-05.',
            operationId: opId,
          },
          reviewRef: env.hospital.collection('cudyrVerifiedContexts').doc('2026-09'),
          auditRef: env.hospital
            .collection('cudyrVerifiedContexts')
            .doc('2026-09')
            .collection('revisions')
            .doc(opId.padEnd(64, '0').slice(0, 64)),
          requestHash: '4'.repeat(64),
          actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
          now: '2026-10-05T20:00:00.000Z',
        })
      );
    // R5-04: Approval MUST fail closed with `data-loss` because day 1 & day 30 disagree on cap1 digest!
    await expect(tryApprove('op-r504-disagree')).rejects.toMatchObject({ code: 'data-loss' });

    // Clean fresh month to test R5-03 (receivedAt) and R5-05 (foreign-episode nextDayObs deletion)!
    const envClean = env.cloneCleanSources();
    envClean.put(cap1Path, origCap1);
    const cleanFull = await readMonthProjection(
      envClean.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(cleanFull.readIncomplete).toBe(false);
    const cleanDays = Array.from({ length: 30 }, (_, i) => {
      const date = `2026-09-${String(i + 1).padStart(2, '0')}`;
      return {
        date,
        revision: cleanFull.days[date].revision,
        fingerprint: cleanFull.days[date].fingerprint,
      };
    });
    const tryApproveClean = (opId: string) =>
      envClean.hospital.firestore.runTransaction((tx: unknown) =>
        approveCudyrMonthV3InTx({
          tx,
          hospital: envClean.hospital,
          input: {
            month: '2026-09',
            days: cleanDays,
            policyVersion: 3,
            expectedRevision: 0,
            expectedMonthRevision: cleanFull.revision,
            reason: 'Prueba de integridad R5-03 y R5-05.',
            operationId: opId,
          },
          reviewRef: envClean.hospital.collection('cudyrVerifiedContexts').doc('2026-09'),
          auditRef: envClean.hospital
            .collection('cudyrVerifiedContexts')
            .doc('2026-09')
            .collection('revisions')
            .doc(opId.padEnd(64, '0').slice(0, 64)),
          requestHash: '5'.repeat(64),
          actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
          now: '2026-10-05T20:00:00.000Z',
        })
      );

    // R5-03: Alter ONLY `receivedAt` on cap-2026-09-01 to before cutoff!
    envClean.put(cap1Path, { ...origCap1, receivedAt: '2026-09-02T10:00:00.000Z' });
    const afterRecvMut = await readMonthProjection(
      envClean.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(afterRecvMut.readIncomplete).toBe(true);
    await expect(tryApproveClean('op-r503-recv')).rejects.toMatchObject({ code: 'data-loss' });
    envClean.put(cap1Path, origCap1);

    // R5-05: Delete foreign-episode nextDayObservation matched only by RUT!
    envClean.del('hospitals/hanga_roa/cudyrHistory/obs-oct01-foreign-ep');
    const afterForeignDel = await readMonthProjection(
      envClean.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(afterForeignDel.readIncomplete).toBe(true);
    await expect(tryApproveClean('op-r505-foreign')).rejects.toMatchObject({ code: 'data-loss' });
  });

  describe('Round 5 continuity, Pass B promotion and TOCTOU invariants', () => {
    it('reconciles conforme first-night dependsOnRevisions on benign anchor closure (R5-06)', async () => {
      // R5-06: First night 2026-10-01 recovered conforme while 2026-10-02 is open -> then 02..31 close cleanly!
      const env06 = createControllableHospital();
      const ep06 = 'ep-r506-fn';
      env06.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
        date: '2026-10-01',
        lastUpdated: '2026-10-01T23:00:00.000Z',
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
      env06.put('hospitals/hanga_roa/dailyRecords/2026-10-02', {
        date: '2026-10-02',
        lastUpdated: '2026-10-02T23:00:00.000Z',
        beds: {
          R1: {
            bedId: 'R1',
            patientName: 'Paciente R506',
            rut: '11.111.111-1',
            documentType: 'RUT',
            clinicalEpisodeId: ep06,
            bedMode: 'Cama',
            admissionDate: '2026-10-01',
            admissionTime: '10:00',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      const sup06Base = supplementRequest();
      const sup06Report = {
        ...sup06Base.report,
        patients: [
          {
            ...sup06Base.report.patients[0]!,
            patientName: 'Paciente R506',
            document: '11111111-1',
            days: Array.from({ length: 31 }, (_, i) => ({
              sourceDay: i + 1,
              sourceColumn: i + 12,
              sourceDate: `2026-10-${String(i + 1).padStart(2, '0')}`,
              originalValue: i === 1 ? 'C2' : '',
              category: i === 1 ? 'C2' : null,
              state: i === 1 ? ('category' as const) : ('blank' as const),
            })),
          },
        ],
      };
      const savedSup06 = await saveCudyrSupplement({
        hospital: env06.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env06.hospital.firestore.runTransaction(fn),
        actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
        data: {
          ...sup06Base,
          operationId: '00000000-0000-4000-8000-000000050601',
          file: { name: 'r506.xls', base64: supplementBytes(sup06Report) },
          report: sup06Report,
          capture: { source: 'extension_monthly_report', observedAt: '2026-10-02T19:00:00Z' },
        },
      });
      const sup06Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup06.id}`;
      env06.put(sup06Path, {
        ...env06.docs.get(sup06Path)!.data,
        importedAt: '2026-10-02T19:00:00.000Z',
      });
      // At 2026-10-02T19:30Z: 01/10 is conforme (rev 1), 02/10 is open (rev 1)!
      const step1 = await readMonthProjection(
        env06.hospital,
        { month: '2026-10', detail: 'control' },
        new Date('2026-10-02T19:30:00.000Z')
      );
      expect(step1.days['2026-10-01'].state).toBe('conforme');
      expect(step1.days['2026-10-01'].revision).toBe(1);
      expect(step1.days['2026-10-02'].state).toBe('open');

      // Now close 02/10 cleanly (complete capture/obs) and fill days 03..31 as empty conforme!
      env06.put('hospitals/hanga_roa/cudyrHistory/obs-2026-10-02', {
        schemaVersion: 1,
        id: 'obs-2026-10-02',
        eventKey: 'ev-2026-10-02',
        censusDate: '2026-10-02',
        attributionRule: 'hhr-night-v1',
        firstCapturedAt: '2026-10-03T18:00:00.000Z',
        lastVerifiedAt: '2026-10-03T18:00:00.000Z',
        firstCapturedBy: 'nurse@example.com',
        firstCaptureRunId: 'run-02',
        lastVerifiedRunId: 'run-02',
        captureCensusDate: '2026-10-02',
        captureContexts: [],
        evaluation: {
          clinicalEpisodeId: ep06,
          source: 'gestion_camas',
          sourceEvaluationId: 'src-02',
          category: 'C2',
          recordedAt: '2026-10-03T01:00:00-05:00',
          author: 'Enf',
        },
      });
      env06.put('hospitals/hanga_roa/cudyrCaptures/cap-2026-10-02', {
        schemaVersion: 1,
        id: 'cap-2026-10-02',
        censusDate: '2026-10-02',
        observationIds: ['obs-2026-10-02'],
        receivedAt: '2026-10-04T18:00:00.000Z',
        receivedBy: 'nurse@example.com',
        verifiedRunId: 'run-02',
        captureContexts: [],
        capture: {
          id: 'cap-2026-10-02-grp',
          clinicalEpisodeId: ep06,
          sourceRunId: 'run-02',
          observedAt: '2026-10-04T18:00:00.000Z',
          status: 'observed',
          metadataStatus: 'complete',
          part: 0,
          totalParts: 1,
          totalEvaluations: 1,
        },
      });
      for (let d = 3; d <= 31; d += 1) {
        const date = `2026-10-${String(d).padStart(2, '0')}`;
        env06.put(`hospitals/hanga_roa/dailyRecords/${date}`, {
          date,
          lastUpdated: `${date}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      const fullOct = await readMonthProjection(
        env06.hospital,
        { month: '2026-10', detail: 'control' },
        new Date('2026-11-05T19:00:00.000Z')
      );
      // Day 1 stays clinically immutable at revision 1 while reconciling dependsOnRevisions!
      expect(fullOct.days['2026-10-01'].revision).toBe(1);
      expect(fullOct.days['2026-10-02'].state).toBe('conforme');
      const indNov = await readIndicatorSummary(
        env06.hospital,
        { throughMonth: '2026-11' },
        new Date('2026-11-05T19:00:00.000Z')
      );
      expect(indNov.months['2026-10'].state).toBe('ready');
      const octApproval = (await env06.hospital.firestore.runTransaction((tx: unknown) =>
        approveCudyrMonthV3InTx({
          tx,
          hospital: env06.hospital,
          input: {
            month: '2026-10',
            days: Array.from({ length: 31 }, (_, i) => {
              const date = `2026-10-${String(i + 1).padStart(2, '0')}`;
              return {
                date,
                revision: fullOct.days[date].revision,
                fingerprint: fullOct.days[date].fingerprint,
              };
            }),
            policyVersion: 3,
            expectedRevision: 0,
            expectedMonthRevision: fullOct.revision,
            reason: 'Cierre oficial octubre tras cierre benigno de ancla 02/10.',
            operationId: 'op-r506-approve-oct',
          },
          reviewRef: env06.hospital.collection('cudyrVerifiedContexts').doc('2026-10'),
          auditRef: env06.hospital
            .collection('cudyrVerifiedContexts')
            .doc('2026-10')
            .collection('revisions')
            .doc('1'.repeat(64)),
          requestHash: '2'.repeat(64),
          actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
          now: '2026-11-05T20:00:00.000Z',
        })
      )) as { persisted: boolean };
      expect(octApproval.persisted).toBe(true);
    });

    it('loads D+1 neighbor for Pass B promoted days when an earlier mutable day gains a discharge (R5-07)', async () => {
      // R5-07: Pass B promotes 2026-08-31 when mutable 2026-08-29 gains a discharge for ep; MUST still load 2026-09-01 neighbor!
      const env07 = createControllableHospital();
      const ep07 = 'ep-r507-prom';
      const otherBed29 = {
        R2: {
          bedId: 'R2',
          patientName: 'Paciente Otro 29',
          rut: '44.444.444-4',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-r507-other',
          bedMode: 'Cama',
          admissionDate: '2026-08-28',
          admissionTime: '08:00',
        },
      };
      env07.put('hospitals/hanga_roa/dailyRecords/2026-08-29', {
        date: '2026-08-29',
        lastUpdated: '2026-08-29T23:00:00.000Z',
        beds: otherBed29,
        discharges: [],
        transfers: [],
        cma: [],
      });
      env07.put('hospitals/hanga_roa/dailyRecords/2026-08-31', {
        date: '2026-08-31',
        lastUpdated: '2026-08-31T23:00:00.000Z',
        beds: {
          R1: {
            bedId: 'R1',
            patientName: 'Paciente R507',
            rut: '33.333.333-3',
            documentType: 'RUT',
            clinicalEpisodeId: ep07,
            bedMode: 'Cama',
            admissionDate: '2026-08-28',
            admissionTime: '08:00',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      env07.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
        date: '2026-09-01',
        lastUpdated: '2026-09-01T19:00:00.000Z',
        beds: {},
        discharges: [
          {
            id: 'dis-sep1-1100',
            bedId: 'R1',
            bedName: 'R1',
            patientName: 'Paciente R507',
            rut: '33.333.333-3',
            time: '11:00',
            movementDate: '2026-09-01',
            clinicalEpisodeId: ep07,
          },
        ],
        transfers: [],
        cma: [],
      });
      const now07 = new Date('2026-09-03T19:00:00.000Z');
      await readMonthProjection(env07.hospital, { month: '2026-08', detail: 'control' }, now07);
      // Now add a contradictory earlier discharge on 2026-08-29 (where ep07 wasn't previously in episodeKeys)!
      env07.put('hospitals/hanga_roa/dailyRecords/2026-08-29', {
        date: '2026-08-29',
        lastUpdated: '2026-09-03T20:00:00.000Z',
        beds: otherBed29,
        discharges: [
          {
            id: 'dis-aug29-1400',
            bedId: 'R1',
            bedName: 'R1',
            patientName: 'Paciente R507',
            rut: '33.333.333-3',
            time: '14:00',
            movementDate: '2026-08-29',
            clinicalEpisodeId: ep07,
          },
        ],
        transfers: [],
        cma: [],
      });
      const inc07 = await readMonthProjection(
        env07.hospital,
        { month: '2026-08', detail: 'control' },
        now07
      );
      const clean07 = await readMonthProjection(
        env07.cloneCleanSources().hospital,
        { month: '2026-08', detail: 'control' },
        now07
      );
      // Both discharges seen -> contradictory dates -> `review: 1`, `state: 'pending'` (exact parity with clean)!
      expect(inc07.days['2026-08-31'].review).toBe(1);
      expect(clean07.days['2026-08-31'].review).toBe(1);
      expect(inc07.days['2026-08-31'].state).toBe('pending');
    });

    it('propagates a late discharge on conforme D01 to mutable D02 while keeping D01 frozen (R5-08)', async () => {
      // R5-08: Conforme D01 edited to add 17:15 discharge reaches mutable D02 while D01 stays frozen!
      const env08 = createControllableHospital();
      seedDay(env08, '2026-08-01', 'ep-r508', 'C2', '2026-08-03T18:00:00.000Z');
      env08.put('hospitals/hanga_roa/dailyRecords/2026-08-02', {
        date: '2026-08-02',
        lastUpdated: '2026-08-02T23:00:00.000Z',
        beds: {
          R1: {
            bedId: 'R1',
            patientName: 'Paciente Concurrencia',
            rut: '11.111.111-1',
            documentType: 'RUT',
            clinicalEpisodeId: 'ep-r508',
            bedMode: 'Cama',
            admissionDate: '2026-08-01',
            admissionTime: '08:00',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      const now08 = new Date('2026-08-04T19:00:00.000Z');
      const init08 = await readMonthProjection(
        env08.hospital,
        { month: '2026-08', detail: 'control' },
        now08
      );
      expect(init08.days['2026-08-01'].state).toBe('conforme');
      expect(init08.days['2026-08-02'].state).toBe('pending');
      expect(init08.days['2026-08-02'].eligible).toBe(1);
      const d1Rev08 = init08.days['2026-08-01'].revision;
      const d1Orig08 = env08.docs.get('hospitals/hanga_roa/dailyRecords/2026-08-01')!.data;
      env08.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
        ...d1Orig08,
        lastUpdated: '2026-08-04T20:00:00.000Z',
        discharges: [
          {
            id: 'dis-r508-1715',
            bedId: 'R1',
            bedName: 'R1',
            patientName: 'Paciente Concurrencia',
            rut: '11.111.111-1',
            time: '17:15',
            movementDate: '2026-08-01',
            clinicalEpisodeId: 'ep-r508',
          },
        ],
      });
      const inc08 = await readMonthProjection(
        env08.hospital,
        { month: '2026-08', detail: 'control' },
        now08
      );
      const clean08 = await readMonthProjection(
        env08.cloneCleanSources().hospital,
        { month: '2026-08', detail: 'control' },
        now08
      );
      expect(inc08.days['2026-08-01'].revision).toBe(d1Rev08);
      expect(inc08.days['2026-08-02'].eligible).toBe(0);
      expect(clean08.days['2026-08-02'].eligible).toBe(0);
      expect(inc08.days['2026-08-02'].state).toBe('conforme');
    });

    it('closes TOCTOU when a mutable continuity anchor is also D+1 of a dirty continuity day (R5-13)', async () => {
      // R5-13: Mutable anchor D03 is ALSO D+1 of dirty continuity day D02 and changes mid-prepare!
      const env13 = createControllableHospital();
      const ep13 = 'ep-r513';
      const mkRec13 = (date: string) => ({
        date,
        lastUpdated: `${date}T23:00:00.000Z`,
        beds: {
          H1C1: {
            bedId: 'H1C1',
            patientName: 'Paciente R513',
            rut: '11.111.111-1',
            documentType: 'RUT',
            clinicalEpisodeId: ep13,
            bedMode: 'Cama',
            admissionDate: '2026-07-28',
            admissionTime: '08:00',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      env13.put('hospitals/hanga_roa/dailyRecords/2026-08-01', mkRec13('2026-08-01'));
      env13.put('hospitals/hanga_roa/dailyRecords/2026-08-03', mkRec13('2026-08-03'));
      const now13 = new Date('2026-08-05T19:00:00.000Z');
      await readMonthProjection(env13.hospital, { month: '2026-08', detail: 'control' }, now13);
      const idx13 = env13.docs.get('hospitals/hanga_roa/cudyrMonths/2026-08')!.data as {
        days: Record<string, Record<string, unknown>>;
      };
      idx13.days['2026-08-02'].dirty = {
        kind: 'manual',
        operationId: 'op-13',
        at: now13.toISOString(),
      };
      // Intercept getAll on dailyRecords/2026-08-03 (after initial metadata read, before full read) to mutate D03!
      let mutated13 = false;
      const origGetAll = env13.hospital.firestore.getAll;
      env13.hospital.firestore.getAll = async (...args: unknown[]) => {
        const last = args[args.length - 1];
        const isFieldMask = Boolean(last && typeof last === 'object' && 'fieldMask' in last);
        if (
          !isFieldMask &&
          !mutated13 &&
          args.some(r => (r as { path?: string })?.path?.endsWith('/dailyRecords/2026-08-03'))
        ) {
          mutated13 = true;
          env13.put('hospitals/hanga_roa/dailyRecords/2026-08-03', {
            date: '2026-08-03',
            lastUpdated: '2026-08-05T19:20:00.000Z',
            beds: {},
            discharges: [],
            transfers: [],
            cma: [],
          });
        }
        return origGetAll(...args);
      };
      const inc13 = await readMonthProjection(
        env13.hospital,
        { month: '2026-08', detail: 'control' },
        now13
      );
      const clean13 = await readMonthProjection(
        env13.cloneCleanSources().hospital,
        { month: '2026-08', detail: 'control' },
        now13
      );
      expect(inc13.days['2026-08-02'].eligible).toBe(0);
      expect(clean13.days['2026-08-02'].eligible).toBe(0);
    });
  });

  describe('Round 6 transaction, Pass B promotion and continuity invariants', () => {
    it('prevents orphan tx.create when D02 mutates between metadata check and reconcile (R6-01)', async () => {
      // R6-01: In R5-06 scenario, mutate D02 lastUpdated between metadata check and full read!
      const env01 = createControllableHospital();
      const ep01 = 'ep-r601-orphan';
      env01.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
        date: '2026-10-01',
        lastUpdated: '2026-10-01T23:00:00.000Z',
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
      const d02Base = {
        date: '2026-10-02',
        lastUpdated: '2026-10-02T23:00:00.000Z',
        beds: {
          R1: {
            bedId: 'R1',
            patientName: 'Paciente R601',
            rut: '11.111.111-1',
            documentType: 'RUT',
            clinicalEpisodeId: ep01,
            bedMode: 'Cama',
            admissionDate: '2026-10-01',
            admissionTime: '10:00',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      };
      env01.put('hospitals/hanga_roa/dailyRecords/2026-10-02', d02Base);
      const sup01Base = supplementRequest();
      const sup01Report = {
        ...sup01Base.report,
        patients: [
          {
            ...sup01Base.report.patients[0]!,
            patientName: 'Paciente R601',
            document: '11111111-1',
            days: Array.from({ length: 31 }, (_, i) => ({
              sourceDay: i + 1,
              sourceColumn: i + 12,
              sourceDate: `2026-10-${String(i + 1).padStart(2, '0')}`,
              originalValue: i === 1 ? 'C2' : '',
              category: i === 1 ? 'C2' : null,
              state: i === 1 ? ('category' as const) : ('blank' as const),
            })),
          },
        ],
      };
      const savedSup01 = await saveCudyrSupplement({
        hospital: env01.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env01.hospital.firestore.runTransaction(fn),
        actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
        data: {
          ...sup01Base,
          operationId: '00000000-0000-4000-8000-000000060101',
          file: { name: 'r601.xls', base64: supplementBytes(sup01Report) },
          report: sup01Report,
          capture: { source: 'extension_monthly_report', observedAt: '2026-10-02T19:00:00Z' },
        },
      });
      const sup01Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup01.id}`;
      env01.put(sup01Path, {
        ...env01.docs.get(sup01Path)!.data,
        importedAt: '2026-10-02T19:00:00.000Z',
      });
      await readMonthProjection(
        env01.hospital,
        { month: '2026-10', detail: 'control' },
        new Date('2026-10-02T19:30:00.000Z')
      );
      // Close D02 cleanly and inject a mid-prepare lastUpdated bump on D02 right after metadata read!
      env01.put('hospitals/hanga_roa/cudyrHistory/obs-r601-02', {
        schemaVersion: 1,
        id: 'obs-r601-02',
        eventKey: 'ev-r601-02',
        censusDate: '2026-10-02',
        attributionRule: 'hhr-night-v1',
        firstCapturedAt: '2026-10-03T18:00:00.000Z',
        lastVerifiedAt: '2026-10-03T18:00:00.000Z',
        firstCapturedBy: 'nurse@example.com',
        firstCaptureRunId: 'run-r601',
        lastVerifiedRunId: 'run-r601',
        captureCensusDate: '2026-10-02',
        captureContexts: [],
        evaluation: {
          clinicalEpisodeId: ep01,
          source: 'gestion_camas',
          sourceEvaluationId: 'src-r601-02',
          category: 'C2',
          recordedAt: '2026-10-03T01:00:00-05:00',
          author: 'Enf',
        },
      });
      env01.put('hospitals/hanga_roa/cudyrCaptures/cap-r601-02', {
        schemaVersion: 1,
        id: 'cap-r601-02',
        censusDate: '2026-10-02',
        observationIds: ['obs-r601-02'],
        receivedAt: '2026-10-04T18:00:00.000Z',
        receivedBy: 'nurse@example.com',
        verifiedRunId: 'run-r601',
        captureContexts: [],
        capture: {
          id: 'cap-r601-02-grp1',
          clinicalEpisodeId: ep01,
          sourceRunId: 'run-r601',
          observedAt: '2026-10-04T18:00:00.000Z',
          status: 'observed',
          metadataStatus: 'complete',
          part: 0,
          totalParts: 1,
          totalEvaluations: 1,
        },
      });
      let bumped01 = false;
      const origGetAll01 = env01.hospital.firestore.getAll;
      env01.hospital.firestore.getAll = async (...args: unknown[]) => {
        const last = args[args.length - 1];
        const isFieldMask = Boolean(last && typeof last === 'object' && 'fieldMask' in last);
        if (
          !isFieldMask &&
          !bumped01 &&
          args.some(r => (r as { path?: string })?.path?.endsWith('/dailyRecords/2026-10-02'))
        ) {
          bumped01 = true;
          env01.put('hospitals/hanga_roa/dailyRecords/2026-10-02', {
            ...d02Base,
            lastUpdated: '2026-10-03T05:00:00.000Z',
          });
        }
        return origGetAll01(...args);
      };
      const res01 = await readMonthProjection(
        env01.hospital,
        { month: '2026-10', detail: 'control' },
        new Date('2026-10-05T19:00:00.000Z')
      );
      // Retries cleanly with ZERO ALREADY_EXISTS orphan revision errors!
      expect(res01.days['2026-10-02'].state).toBe('conforme');
      expect(res01.days['2026-10-01'].state).toBe('conforme');
    });

    it('purges stale Pass-A movements on Pass-B promotion when D30 discharge is removed mid-flight (R6-02)', async () => {
      // R6-02: Pass B TOCTOU — D30 loaded as D29 liveNeighbor then promoted; delete D30's discharge right before Pass B full read!
      const env02 = createControllableHospital();
      const ep02 = 'ep-r602-passb';
      const otherBed02 = {
        R2: {
          bedId: 'R2',
          patientName: 'Otro R602',
          rut: '44.444.444-4',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-r602-other',
          bedMode: 'Cama',
          admissionDate: '2026-08-25',
          admissionTime: '08:00',
        },
      };
      const d30Bed = {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R602',
          rut: '22.222.222-2',
          documentType: 'RUT',
          clinicalEpisodeId: ep02,
          bedMode: 'Cama',
          admissionDate: '2026-08-25',
          admissionTime: '08:00',
        },
      };
      const otherBed30 = {
        R3: {
          bedId: 'R3',
          patientName: 'Otro R602 D30',
          rut: '55.555.555-5',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-r602-other-30',
          bedMode: 'Cama',
          admissionDate: '2026-08-25',
          admissionTime: '08:00',
        },
      };
      env02.put('hospitals/hanga_roa/dailyRecords/2026-08-29', {
        date: '2026-08-29',
        lastUpdated: '2026-08-29T23:00:00.000Z',
        beds: otherBed02,
        discharges: [],
        transfers: [],
        cma: [],
      });
      // D30 has its own independent pending bed (otherBed30) so D29 and D30 do NOT share episodes
      // initially — D30 loads as D29's liveNeighbor in Pass A, then gets promoted in Pass B!
      env02.put('hospitals/hanga_roa/dailyRecords/2026-08-30', {
        date: '2026-08-30',
        lastUpdated: '2026-08-30T23:00:00.000Z',
        beds: { ...d30Bed, ...otherBed30 },
        discharges: [
          {
            id: 'dis-r602-30',
            bedId: 'R1',
            bedName: 'R1',
            patientName: 'Paciente R602',
            rut: '22.222.222-2',
            time: '15:00',
            movementDate: '2026-08-30',
            clinicalEpisodeId: ep02,
          },
        ],
        transfers: [],
        cma: [],
      });
      const now02 = new Date('2026-09-02T19:00:00.000Z');
      await readMonthProjection(env02.hospital, { month: '2026-08', detail: 'control' }, now02);
      // Add discharge on D29 for ep02 -> Pass A reads D29 + D30(liveNeighbor), then Pass B promotes D30!
      env02.put('hospitals/hanga_roa/dailyRecords/2026-08-29', {
        date: '2026-08-29',
        lastUpdated: '2026-09-02T20:00:00.000Z',
        beds: otherBed02,
        discharges: [
          {
            id: 'dis-r602-29',
            bedId: 'R1',
            bedName: 'R1',
            patientName: 'Paciente R602',
            rut: '22.222.222-2',
            time: '14:00',
            movementDate: '2026-08-29',
            clinicalEpisodeId: ep02,
          },
        ],
        transfers: [],
        cma: [],
      });
      let d30FullReads = 0;
      const origGetAll02 = env02.hospital.firestore.getAll;
      env02.hospital.firestore.getAll = async (...args: unknown[]) => {
        const last = args[args.length - 1];
        const isFieldMask = Boolean(last && typeof last === 'object' && 'fieldMask' in last);
        if (
          !isFieldMask &&
          args.some(r => (r as { path?: string })?.path?.endsWith('/dailyRecords/2026-08-30'))
        ) {
          d30FullReads += 1;
          if (d30FullReads === 2) {
            // Delete D30's discharge right before Pass B reads D30 as promoted target!
            env02.put('hospitals/hanga_roa/dailyRecords/2026-08-30', {
              date: '2026-08-30',
              lastUpdated: '2026-09-02T20:05:00.000Z',
              beds: { ...d30Bed, ...otherBed30 },
              discharges: [],
              transfers: [],
              cma: [],
            });
          }
        }
        return origGetAll02(...args);
      };
      const inc02 = await readMonthProjection(
        env02.hospital,
        { month: '2026-08', detail: 'control' },
        now02
      );
      const clean02 = await readMonthProjection(
        env02.cloneCleanSources().hospital,
        { month: '2026-08', detail: 'control' },
        now02
      );
      // D30 MUST NOT retain the deleted Pass-A discharge -> 0 review (excluded by D29 discharge alone)!
      expect(inc02.days['2026-08-30'].review).toBe(0);
      expect(clean02.days['2026-08-30'].review).toBe(0);
      expect(inc02.days['2026-08-30'].excluded).toBe(clean02.days['2026-08-30'].excluded);
    });

    it('loads newly discovered frozen sibling days when sin_censo D02 gains a census for an existing episode (R6-03)', async () => {
      // R6-03: D01 conforme + D02 sin_censo -> then D02 gets census with same ep + capture AND D01 gets 17:15 discharge!
      const env03 = createControllableHospital();
      const ep03 = 'ep-r603-newep';
      seedDay(env03, '2026-08-01', ep03, 'C2', '2026-08-04T18:00:00.000Z');
      const now03 = new Date('2026-08-05T19:00:00.000Z');
      await readMonthProjection(env03.hospital, { month: '2026-08', detail: 'control' }, now03);
      // Now add D02 with ep03 + complete capture/obs AND add 17:15 discharge on frozen conforme D01!
      seedDay(env03, '2026-08-02', ep03, 'C2', '2026-08-04T18:00:00.000Z');
      const d01Old03 = env03.docs.get('hospitals/hanga_roa/dailyRecords/2026-08-01')!.data;
      env03.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
        ...d01Old03,
        lastUpdated: '2026-08-05T20:00:00.000Z',
        discharges: [
          {
            id: 'dis-r603-01',
            bedId: 'H1C1',
            bedName: 'H1C1',
            patientName: 'Paciente Concurrencia',
            rut: '11.111.111-1',
            time: '17:15',
            movementDate: '2026-08-01',
            clinicalEpisodeId: ep03,
          },
        ],
      });
      const inc03 = await readMonthProjection(
        env03.hospital,
        { month: '2026-08', detail: 'control' },
        now03
      );
      const clean03 = await readMonthProjection(
        env03.cloneCleanSources().hospital,
        { month: '2026-08', detail: 'control' },
        now03
      );
      expect(inc03.days['2026-08-01'].eligible).toBe(1); // frozen conforme D01 immutable
      expect(inc03.days['2026-08-02'].eligible).toBe(0); // D02 discovers D01 sibling & excludes!
      expect(inc03.days['2026-08-02'].excluded).toBe(1);
      expect(clean03.days['2026-08-02'].eligible).toBe(0);
    });

    it('evaluates continuity anchors with live movements and validates episodeSourceStamps in approval tx (R6-04, R6-05)', async () => {
      // R6-04 & R6-05: D01 & D03 conforme, D02 reconstructed via continuity -> add 17:15 discharge on D01!
      const env04 = createControllableHospital();
      const ep04 = 'ep-r604-cont';
      seedDay(env04, '2026-09-01', ep04, 'C2', '2026-09-05T18:00:00.000Z');
      seedDay(env04, '2026-09-03', ep04, 'C2', '2026-09-05T18:00:00.000Z');
      // Seed empty days 04..30 so the month is approvable once D02 is reconstructed!
      for (let d = 4; d <= 30; d += 1) {
        const date = `2026-09-${String(d).padStart(2, '0')}`;
        env04.put(`hospitals/hanga_roa/dailyRecords/${date}`, {
          date,
          lastUpdated: `${date}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      const ctxBytes04 = Buffer.from(JSON.stringify({ ok: true }));
      const ctxHash04 = createHash('sha256').update(ctxBytes04).digest('hex');
      env04.put(`hospitals/hanga_roa/cudyrContextEvidence/${ctxHash04}`, {
        name: 'ev.json',
        base64: ctxBytes04.toString('base64'),
        sha256: ctxHash04,
        byteLength: ctxBytes04.length,
      });
      env04.put('hospitals/hanga_roa/cudyrVerifiedContexts/2026-09', {
        schemaVersion: 1,
        month: '2026-09',
        revision: 1,
        verification: 'reviewed_documentary_context',
        updatedAt: '2026-10-05T10:00:00.000Z',
        reviewedBy: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
        files: [{ name: 'ev.json', sha256: ctxHash04, byteLength: ctxBytes04.length }],
        entries: [],
        reconstructedDays: [
          {
            date: '2026-09-02',
            reason: 'Reconstrucción documental de prueba entre D01 y D03.',
            evidenceHashes: [ctxHash04],
          },
        ],
      });
      // Also give D02 a valid observation & capture so D02 is approvable before D01 is mutated!
      env04.put('hospitals/hanga_roa/cudyrHistory/obs-r604-02', {
        schemaVersion: 1,
        id: 'obs-r604-02',
        eventKey: 'ev-r604-02',
        censusDate: '2026-09-02',
        attributionRule: 'hhr-night-v1',
        firstCapturedAt: '2026-09-04T18:00:00.000Z',
        lastVerifiedAt: '2026-09-04T18:00:00.000Z',
        firstCapturedBy: 'nurse@example.com',
        firstCaptureRunId: 'run-r604',
        lastVerifiedRunId: 'run-r604',
        captureCensusDate: '2026-09-02',
        captureContexts: [],
        evaluation: {
          clinicalEpisodeId: ep04,
          source: 'gestion_camas',
          sourceEvaluationId: 'src-r604-02',
          category: 'C2',
          recordedAt: '2026-09-03T01:00:00-05:00',
          author: 'Enf',
        },
      });
      env04.put('hospitals/hanga_roa/cudyrCaptures/cap-r604-02', {
        schemaVersion: 1,
        id: 'cap-r604-02',
        censusDate: '2026-09-02',
        observationIds: ['obs-r604-02'],
        receivedAt: '2026-09-04T18:00:00.000Z',
        receivedBy: 'nurse@example.com',
        verifiedRunId: 'run-r604',
        captureContexts: [],
        capture: {
          id: 'cap-r604-02-grp1',
          clinicalEpisodeId: ep04,
          sourceRunId: 'run-r604',
          observedAt: '2026-09-04T18:00:00.000Z',
          status: 'observed',
          metadataStatus: 'complete',
          part: 0,
          totalParts: 1,
          totalEvaluations: 1,
        },
      });
      const now04 = new Date('2026-10-05T19:00:00.000Z');
      const before04 = await readMonthProjection(
        env04.hospital,
        { month: '2026-09', detail: 'control' },
        now04
      );
      expect(before04.days['2026-09-02'].eligible).toBe(1);
      expect(before04.days['2026-09-02'].approvable).toBe(true);

      // Mutate D01 to add a 17:15 discharge!
      const d01Old04 = env04.docs.get('hospitals/hanga_roa/dailyRecords/2026-09-01')!.data;
      env04.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
        ...d01Old04,
        lastUpdated: '2026-10-05T19:10:00.000Z',
        discharges: [
          {
            id: 'dis-r604-01',
            bedId: 'H1C1',
            bedName: 'H1C1',
            patientName: 'Paciente Concurrencia',
            rut: '11.111.111-1',
            time: '17:15',
            movementDate: '2026-09-01',
            clinicalEpisodeId: ep04,
          },
        ],
      });
      // R6-05: Approving IMMEDIATELY without reloading MUST abort because D02's episodeSourceStamps[D01] drifted!
      await expect(
        env04.hospital.firestore.runTransaction((tx: unknown) =>
          approveCudyrMonthV3InTx({
            tx,
            hospital: env04.hospital,
            input: {
              month: '2026-09',
              days: Array.from({ length: 30 }, (_, i) => {
                const date = `2026-09-${String(i + 1).padStart(2, '0')}`;
                return {
                  date,
                  revision: before04.days[date].revision,
                  fingerprint: before04.days[date].fingerprint,
                };
              }),
              policyVersion: 3,
              expectedRevision: 1,
              expectedMonthRevision: before04.revision,
              reason: 'Intento de cierre tras alta en D01 sin recargar.',
              operationId: 'op-r605-stale-approve',
            },
            reviewRef: env04.hospital.collection('cudyrVerifiedContexts').doc('2026-09'),
            auditRef: env04.hospital
              .collection('cudyrVerifiedContexts')
              .doc('2026-09')
              .collection('revisions')
              .doc('3'.repeat(64)),
            requestHash: '4'.repeat(64),
            actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
            now: '2026-10-05T19:15:00.000Z',
          })
        )
      ).rejects.toMatchObject({ code: 'aborted' });

      // R6-04: Reloading now evaluates continuity anchor D01 with live movements -> D02 drops to 0 eligible (exact match with clean)!
      const after04 = await readMonthProjection(
        env04.hospital,
        { month: '2026-09', detail: 'control' },
        now04
      );
      const clean04 = await readMonthProjection(
        env04.cloneCleanSources().hospital,
        { month: '2026-09', detail: 'control' },
        now04
      );
      expect(after04.days['2026-09-02'].eligible).toBe(0);
      expect(clean04.days['2026-09-02'].eligible).toBe(0);
    });
  });

  describe('Round 6 cross-month conflict and backing evidence invariants', () => {
    const buildR6OctSupplement = () => {
      const sup06Base = supplementRequest();
      const sup06Report = {
        ...sup06Base.report,
        patients: [
          {
            ...sup06Base.report.patients[0]!,
            patientName: 'Paciente R606V3',
            document: '11111111-1',
            days: Array.from({ length: 31 }, (_, i) => ({
              sourceDay: i + 1,
              sourceColumn: i + 12,
              sourceDate: `2026-10-${String(i + 1).padStart(2, '0')}`,
              originalValue: i === 0 ? 'C2' : '',
              category: i === 0 ? 'C2' : null,
              state: i === 0 ? ('category' as const) : ('blank' as const),
            })),
          },
        ],
      };
      return { sup06Base, sup06Report };
    };

    it('detects cross-month conflict against Policy v2 official report and aligns archiveState (R6-06, R6-15)', async () => {
      // R6-06 (Policy v2 predecessor) + R6-15 (archiveState must be pending on identity_conflict)!
      const env06 = createControllableHospital();
      const ep06 = 'ep-r606-v2';
      const dOct01Rec = {
        date: '2026-10-01',
        lastUpdated: '2026-10-01T23:00:00.000Z',
        beds: {
          R1: {
            bedId: 'R1',
            patientName: 'Paciente R606',
            rut: '11.111.111-1',
            documentType: 'RUT',
            clinicalEpisodeId: ep06,
            bedMode: 'Cama',
            admissionDate: '2026-09-25',
            admissionTime: '08:00',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      };
      env06.put('hospitals/hanga_roa/dailyRecords/2026-10-01', dOct01Rec);
      // Seed a valid Policy v2 official report for 2026-09 claiming XLS col 2026-10-01 C2 on 2026-09-30!
      const v2PayloadObj = {
        schemaVersion: 1,
        from: '2026-09-01',
        to: '2026-09-30',
        generatedAt: '2026-10-02T18:00:00.000Z',
        rows: [
          {
            date: '2026-09-30',
            clinicalEpisodeId: ep06,
            rut: '11.111.111-1',
            monthlyEvidence: { sourceDate: '2026-10-01', state: 'found', category: 'C2' },
            evaluation: { category: 'C2', source: 'Eloísa · informe mensual' },
          },
        ],
        coverage: [],
        observations: [],
        captures: [],
        corrections: [],
        dischargeAudit: [],
        issues: [],
      };
      const v2Packed = gzipSync(Buffer.from(JSON.stringify(v2PayloadObj), 'utf8')).toString(
        'base64'
      );
      const v2SrcVer = await sourceVersion(env06.hospital, '2026-09');
      const v2RealVer = createHash('sha256')
        .update(JSON.stringify([v2SrcVer, v2PayloadObj]))
        .digest('hex');
      env06.put('hospitals/hanga_roa/cudyrOfficialReports/2026-09', {
        schemaVersion: 1,
        policyVersion: 2,
        month: '2026-09',
        version: v2RealVer,
        sourceVersion: v2SrcVer,
        savedAt: '2026-10-02T18:00:00.000Z',
        encoding: 'gzip-json',
        report: v2Packed,
      });
      // Add discordant evening B2 observation at 20:15 on 2026-10-01 + XLS C2 on col 2026-10-01!
      env06.put('hospitals/hanga_roa/cudyrHistory/obs-r606-b2', {
        schemaVersion: 1,
        id: 'obs-r606-b2',
        eventKey: 'ev-r606-b2',
        censusDate: '2026-10-01',
        attributionRule: 'hhr-night-v1',
        firstCapturedAt: '2026-10-03T18:00:00.000Z',
        lastVerifiedAt: '2026-10-03T18:00:00.000Z',
        firstCapturedBy: 'nurse@example.com',
        firstCaptureRunId: 'run-r606',
        lastVerifiedRunId: 'run-r606',
        captureCensusDate: '2026-10-01',
        captureContexts: [],
        evaluation: {
          clinicalEpisodeId: ep06,
          source: 'gestion_camas',
          sourceEvaluationId: 'src-r606-b2',
          category: 'B2',
          recordedAt: '2026-10-01T20:15:00-05:00',
          author: 'Enf',
        },
      });
      env06.put('hospitals/hanga_roa/cudyrCaptures/cap-r606', {
        schemaVersion: 1,
        id: 'cap-r606',
        censusDate: '2026-10-01',
        observationIds: ['obs-r606-b2'],
        receivedAt: '2026-10-03T18:00:00.000Z',
        receivedBy: 'nurse@example.com',
        verifiedRunId: 'run-r606',
        captureContexts: [],
        capture: {
          id: 'cap-r606-grp00001',
          clinicalEpisodeId: ep06,
          sourceRunId: 'run-r606',
          observedAt: '2026-10-03T18:00:00.000Z',
          status: 'observed',
          metadataStatus: 'complete',
          part: 0,
          totalParts: 1,
          totalEvaluations: 1,
        },
      });
      const octFromV2 = await readMonthProjection(
        env06.hospital,
        { month: '2026-10', detail: 'control' },
        new Date('2026-10-05T19:00:00.000Z')
      );
      // R6-06 + R6-15: 2026-10-01 MUST be flagged identity_conflict AND archiveState='pending' (never 'complete')!
      expect(octFromV2.days['2026-10-01'].state).toBe('pending');
      expect(octFromV2.days['2026-10-01'].reason).toBe('identity_conflict');
      expect(octFromV2.days['2026-10-01'].archiveState).toBe('pending');
    });

    it('detects missing v3 predecessor revision and refreshes cross-month conflict in indicator summary (R6-06, R6-14)', async () => {
      // R6-06 (missing v3 predecessor rev) + R6-14 (cross-month indicator summary refresh)!
      const env06v3 = createControllableHospital();
      const ep06v3 = 'ep-r606-v3';
      env06v3.put('hospitals/hanga_roa/dailyRecords/2026-09-30', {
        date: '2026-09-30',
        lastUpdated: '2026-09-30T23:00:00.000Z',
        beds: {
          R1: {
            bedId: 'R1',
            patientName: 'Paciente R606V3',
            rut: '11.111.111-1',
            documentType: 'RUT',
            clinicalEpisodeId: ep06v3,
            bedMode: 'Cama',
            admissionDate: '2026-09-25',
            admissionTime: '08:00',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      env06v3.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
        date: '2026-10-01',
        lastUpdated: '2026-10-01T23:00:00.000Z',
        beds: {
          R1: {
            bedId: 'R1',
            patientName: 'Paciente R606V3',
            rut: '11.111.111-1',
            documentType: 'RUT',
            clinicalEpisodeId: ep06v3,
            bedMode: 'Cama',
            admissionDate: '2026-09-25',
            admissionTime: '08:00',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      const { sup06Base, sup06Report } = buildR6OctSupplement();
      const savedSup06v3 = await saveCudyrSupplement({
        hospital: env06v3.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env06v3.hospital.firestore.runTransaction(fn),
        actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
        data: {
          ...sup06Base,
          operationId: '00000000-0000-4000-8000-000000060601',
          file: { name: 'r606.xls', base64: supplementBytes(sup06Report) },
          report: sup06Report,
          capture: { source: 'extension_monthly_report', observedAt: '2026-10-03T18:00:00Z' },
        },
      });
      const sup06v3Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup06v3.id}`;
      env06v3.put(sup06v3Path, {
        ...env06v3.docs.get(sup06v3Path)!.data,
        importedAt: '2026-10-03T18:00:00.000Z',
      });
      const now06v3 = new Date('2026-10-05T19:00:00.000Z');
      await readMonthProjection(env06v3.hospital, { month: '2026-09', detail: 'control' }, now06v3);
      // Add evening obs on 2026-10-01
      env06v3.put('hospitals/hanga_roa/cudyrHistory/obs-r606v3', {
        schemaVersion: 1,
        id: 'obs-r606v3',
        eventKey: 'ev-r606v3',
        censusDate: '2026-10-01',
        attributionRule: 'hhr-night-v1',
        firstCapturedAt: '2026-10-03T18:00:00.000Z',
        lastVerifiedAt: '2026-10-03T18:00:00.000Z',
        firstCapturedBy: 'nurse@example.com',
        firstCaptureRunId: 'run-r606v3',
        lastVerifiedRunId: 'run-r606v3',
        captureCensusDate: '2026-10-01',
        captureContexts: [],
        evaluation: {
          clinicalEpisodeId: ep06v3,
          source: 'gestion_camas',
          sourceEvaluationId: 'src-r606v3',
          category: 'C2',
          recordedAt: '2026-10-01T20:15:00-05:00',
          author: 'Enf',
        },
      });
      env06v3.put('hospitals/hanga_roa/cudyrCaptures/cap-r606v3', {
        schemaVersion: 1,
        id: 'cap-r606v3',
        censusDate: '2026-10-01',
        observationIds: ['obs-r606v3'],
        receivedAt: '2026-10-03T18:00:00.000Z',
        receivedBy: 'nurse@example.com',
        verifiedRunId: 'run-r606v3',
        captureContexts: [],
        capture: {
          id: 'cap-r606v3-grp0001',
          clinicalEpisodeId: ep06v3,
          sourceRunId: 'run-r606v3',
          observedAt: '2026-10-03T18:00:00.000Z',
          status: 'observed',
          metadataStatus: 'complete',
          part: 0,
          totalParts: 1,
          totalEvaluations: 1,
        },
      });
      // First test deleting ONLY 2026-09-30_r1 while keeping 2026-09 index -> MUST fail closed with `data-loss`!
      const savedRevSep30 = env06v3.docs.get(
        'hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-30_r1'
      )!.data;
      env06v3.del('hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-30_r1');
      await expect(
        readMonthProjection(env06v3.hospital, { month: '2026-10', detail: 'control' }, now06v3)
      ).rejects.toMatchObject({ code: 'data-loss' });
      // Restore 2026-09-30_r1 -> October detects conflict, then exclude 2026-09-30 & reload September -> indicator for October MUST immediately see 1/1 (R6-14)!
      env06v3.put('hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-30_r1', savedRevSep30);
      const octConflicted = await readMonthProjection(
        env06v3.hospital,
        { month: '2026-10', detail: 'control' },
        now06v3
      );
      expect(octConflicted.days['2026-10-01'].reason).toBe('identity_conflict');
      expect(octConflicted.days['2026-10-01'].archiveState).toBe('pending');
      await saveCudyrExclusion({
        hospital: env06v3.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env06v3.hospital.firestore.runTransaction(fn),
        actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
        data: {
          kind: 'save-daily-exclusion',
          schemaVersion: 1,
          confirmed: true,
          date: '2026-09-30',
          clinicalEpisodeId: ep06v3,
          expectedRevision: 0,
          reason: 'not_hospitalized',
          note: 'Exclusión de prueba para resolver R6-14 en octubre.',
          operationId: '00000000-0000-4000-8000-000000061401',
        },
      });
      await readMonthProjection(env06v3.hospital, { month: '2026-09', detail: 'control' }, now06v3);
      const indOct14 = await readIndicatorSummary(
        env06v3.hospital,
        { throughMonth: '2026-10' },
        now06v3
      );
      expect(indOct14.months['2026-10'].state).toBe('ready');
      expect(indOct14.months['2026-10'].categorized).toBe(1);
    });

    it('verifies backing binary supplement/evidence files and exported audit fields in full read (R6-07, R6-08)', async () => {
      // R6-07 (missing cudyrSupplementFiles & cudyrContextEvidence) + R6-08 (tampered exported audit fields)!
      const env07 = createControllableHospital();
      const { sup06Base, sup06Report } = buildR6OctSupplement();
      const ep07 = 'ep-r607-aud';
      seedDay(env07, '2026-10-01', ep07, 'C2', '2026-10-04T18:00:00.000Z');
      const savedSup07 = await saveCudyrSupplement({
        hospital: env07.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env07.hospital.firestore.runTransaction(fn),
        actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
        data: {
          ...sup06Base,
          operationId: '00000000-0000-4000-8000-000000060701',
          file: { name: 'r607.xls', base64: supplementBytes(sup06Report) },
          report: sup06Report,
          capture: { source: 'extension_monthly_report', observedAt: '2026-10-03T18:00:00Z' },
        },
      });
      const sup07Doc = env07.docs.get(
        `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup07.id}`
      )!.data as { file: { sha256: string } };
      env07.put(`hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup07.id}`, {
        ...sup07Doc,
        importedAt: '2026-10-03T18:00:00.000Z',
      });
      const ctxBytes07 = Buffer.from(JSON.stringify({ ctx: 'r607' }));
      const ctxHash07 = createHash('sha256').update(ctxBytes07).digest('hex');
      env07.put(`hospitals/hanga_roa/cudyrContextEvidence/${ctxHash07}`, {
        name: 'ev07.json',
        base64: ctxBytes07.toString('base64'),
        sha256: ctxHash07,
        byteLength: ctxBytes07.length,
      });
      env07.put('hospitals/hanga_roa/cudyrVerifiedContexts/2026-10', {
        schemaVersion: 1,
        month: '2026-10',
        revision: 1,
        verification: 'reviewed_documentary_context',
        updatedAt: '2026-10-04T10:00:00.000Z',
        reviewedBy: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
        files: [{ name: 'ev07.json', sha256: ctxHash07, byteLength: ctxBytes07.length }],
        entries: [],
        reconstructedDays: [
          {
            date: '2026-10-02',
            reason: 'Reconstrucción documental de prueba para verificar cudyrContextEvidence.',
            evidenceHashes: [ctxHash07],
          },
        ],
      });
      // Also add a real discharge correction with previousDischarge so R6-08 covers it!
      await saveDischargeCorrection({
        hospital: env07.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env07.hospital.firestore.runTransaction(fn),
        actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
        data: {
          kind: 'correct-discharge',
          schemaVersion: 1,
          confirmed: true,
          clinicalEpisodeId: ep07,
          authorityDate: '2026-10-01',
          actualDischarge: { date: '2026-10-02', time: '14:00', timeZone: 'Pacific/Easter' },
          reason: 'Corrección de alta real para verificar digest de auditoría R6-08.',
          expectedRevision: 0,
          operationId: '00000000-0000-4000-8000-000000060801',
        },
      });
      const now07 = new Date('2026-10-05T19:00:00.000Z');
      const cleanFull07 = await readMonthProjection(
        env07.hospital,
        { month: '2026-10', detail: 'full' },
        now07
      );
      expect(cleanFull07.readIncomplete).toBe(false);

      // R6-07a: Remove ONLY `cudyrSupplementFiles/{sha256}` -> `full` MUST report readIncomplete=true!
      const suppFilePath = `hospitals/hanga_roa/cudyrSupplementFiles/${sup07Doc.file.sha256}`;
      const savedSuppFile = env07.docs.get(suppFilePath)!.data;
      env07.del(suppFilePath);
      const missingSuppFile = await readMonthProjection(
        env07.hospital,
        { month: '2026-10', detail: 'full' },
        now07
      );
      expect(missingSuppFile.readIncomplete).toBe(true);
      env07.put(suppFilePath, savedSuppFile);

      // R6-07b: Remove ONLY `cudyrContextEvidence/{hash}` -> `full` MUST report readIncomplete=true!
      const ctxFilePath = `hospitals/hanga_roa/cudyrContextEvidence/${ctxHash07}`;
      const savedCtxFile = env07.docs.get(ctxFilePath)!.data;
      env07.del(ctxFilePath);
      const missingCtxFile = await readMonthProjection(
        env07.hospital,
        { month: '2026-10', detail: 'full' },
        now07
      );
      expect(missingCtxFile.readIncomplete).toBe(true);
      env07.put(ctxFilePath, savedCtxFile);

      // R6-08a: Mutate `firstCapturedBy` on observation -> `full` MUST report readIncomplete=true!
      const obsPath07 = 'hospitals/hanga_roa/cudyrHistory/obs-2026-10-01';
      const savedObs07 = env07.docs.get(obsPath07)!.data;
      env07.put(obsPath07, { ...savedObs07, firstCapturedBy: 'tampered@example.com' });
      expect(
        (await readMonthProjection(env07.hospital, { month: '2026-10', detail: 'full' }, now07))
          .readIncomplete
      ).toBe(true);
      env07.put(obsPath07, savedObs07);

      // R6-08b: Mutate `receivedBy` on capture -> `full` MUST report readIncomplete=true!
      const capPath07 = 'hospitals/hanga_roa/cudyrCaptures/cap-2026-10-01';
      const savedCap07 = env07.docs.get(capPath07)!.data;
      env07.put(capPath07, { ...savedCap07, receivedBy: 'tampered@example.com' });
      expect(
        (await readMonthProjection(env07.hospital, { month: '2026-10', detail: 'full' }, now07))
          .readIncomplete
      ).toBe(true);
      env07.put(capPath07, savedCap07);

      // R6-08c: Mutate `previousDischarge` on discharge correction -> `full` MUST report readIncomplete=true!
      const corrKey07 = [...env07.docs.keys()].find(k =>
        k.includes('/cudyrDischargeCorrections/')
      )!;
      const savedCorr07 = env07.docs.get(corrKey07)!.data;
      env07.put(corrKey07, {
        ...savedCorr07,
        previousDischarge: { date: '2026-10-01', time: '09:00' },
      });
      expect(
        (await readMonthProjection(env07.hospital, { month: '2026-10', detail: 'full' }, now07))
          .readIncomplete
      ).toBe(true);
    });
  });
});
