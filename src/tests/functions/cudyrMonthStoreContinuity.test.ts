import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import {
  approveMonthV3InTx,
  archiveTestHistoryCapture,
  buildBedOccupant,
  buildDischarge,
  buildTestV2OfficialReport,
  buildVerifiedContextEntry,
  capturePath,
  createControllableHospital,
  dayRevisionPath,
  extractApprovalDays,
  findDocPath,
  getMonthIndex,
  HOSPITAL_PATH,
  markDatesDirty,
  observationPath,
  onDailyRecordFullRead,
  patchDailyRecord,
  patchMonthDay,
  putCompleteCapture,
  putDailyRecord,
  putTestContextEvidence,
  putTestObservation,
  putTestVerifiedContext,
  readControlMonth,
  readFullMonth,
  saveTestCensusApproval,
  saveTestDischargeCorrection,
  saveTestExclusion,
  saveTestSupplement,
  seedDay,
  seedEmptyMonthDays,
  seedEpisodeAcrossDays,
  seedEpisodeObsAndCapture,
  seedFullMonth,
  seedSingleBedDay,
  setDayDischarges,
  setSingleDischarge,
  setupRayenSyncRecord,
  tamperDayRevisionPayload,
  tamperDoc,
} from '@/tests/support/cudyrMonthStoreHospital';

const require = createRequire(import.meta.url);
const { readIndicatorSummary } = require('../../../functions/lib/cudyr/cudyrMonthQueries.js');
const { readOfficialReport } = require('../../../functions/lib/cudyr/cudyrOfficialReportStore.js');

describe('cudyrMonthStore: continuidad entre noches, evidencia y conflictos entre meses', () => {
  it('isolates day-scoped reconciliation issues, checks mutable stamps in indicator-summary, and uses a fresh clock on retry (P1-H, P1-I, P2-A)', async () => {
    const env = createControllableHospital();
    seedDay(env, '2026-08-01', 'ep-h-1');
    seedDay(env, '2026-08-02', 'ep-h-2');
    putTestVerifiedContext(env, '2026-08', {
      updatedAt: '2026-08-04T10:00:00.000Z',
      entries: [
        buildVerifiedContextEntry('2026-08-02', 'ep-h-2', '9'.repeat(64), {
          sourceRow: 10,
          admissionAt: '2026-08-01T10:00:00-06:00',
          dischargeAt: '2026-08-04T10:00:00-06:00',
          document: '11111111-1',
          basis: 'reviewed_documentary_context',
          reason: 'Prueba de aislamiento de incidencia localizada.',
          evidenceHashes: ['a'.repeat(64)],
        }),
      ],
    });

    const withIssue = await readControlMonth(
      env.hospital,
      '2026-08',
      new Date('2026-08-04T19:00:00.000Z')
    );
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

    // P1-I: Seed full August (days 3..30 conforme, day 31 mutable pending), then edit day 31 directly.
    seedFullMonth(env, '2026-08', 'ep-h-1', {
      from: 3,
      to: 30,
      observedAt: '2026-08-03T18:00:00.000Z',
    });
    seedSingleBedDay(env, '2026-08-31', 'ep-mut-31', {
      patientName: 'Paciente Mutable 31',
      rut: '44.444.444-4',
      admissionDate: '2026-08-29',
    });
    await readControlMonth(env.hospital, '2026-08', new Date('2026-09-05T19:00:00.000Z'));
    putDailyRecord(env, '2026-08-31', { lastUpdated: '2026-09-06T12:00:00.000Z' });
    const indicatorAfterMutate = await readIndicatorSummary(
      env.hospital,
      { throughMonth: '2026-09' },
      new Date('2026-09-06T19:00:00.000Z')
    );
    expect(indicatorAfterMutate.months['2026-08'].state).toBe('missing');

    // P2-A: Fresh clock on retry — capture arrives 1s after attempt 0 started.
    const envClock = createControllableHospital();
    seedSingleBedDay(envClock, '2026-08-01', 'ep-clock-1', {
      patientName: 'Paciente Reloj',
      rut: '55.555.555-5',
      admissionDate: '2026-07-30',
    });
    let currentMs = Date.parse('2026-08-03T18:00:00.000Z');
    envClock.setBeforeNextTx(async () => {
      const receivedAt = new Date(currentMs + 1000).toISOString();
      currentMs += 2000;
      putCompleteCapture(envClock, 'cap-clock-1', {
        censusDate: '2026-08-02',
        clinicalEpisodeId: 'ep-clock-1',
        observedAt: receivedAt,
        runId: 'run-clock',
        captureId: 'cap-clock-group-01',
        receivedBy: 'nurse@example.com',
      });
      await markDatesDirty(envClock, ['2026-08-01'], {
        kind: 'archive-cudyr',
        operationId: 'run-clock',
        onlyMutable: true,
      });
    });
    const clockResult = await readControlMonth(
      envClock.hospital,
      '2026-08',
      () => new Date(currentMs)
    );
    expect(clockResult.days['2026-08-01'].state).toBe('conforme');
  });

  it('uses live movements of an edited conforme D+1 neighbor matching a clean rebuild while keeping D+1 frozen (R3-01)', async () => {
    const env = createControllableHospital();
    seedSingleBedDay(env, '2026-08-01', 'ep-r301', {
      patientName: 'Paciente D1',
      admissionDate: '2026-07-30',
    });
    seedDay(env, '2026-08-02', 'ep-other-d2', 'C2', '2026-08-04T18:00:00.000Z');
    const initial = await readControlMonth(
      env.hospital,
      '2026-08',
      new Date('2026-08-04T19:00:00.000Z')
    );
    expect(initial.days['2026-08-01'].state).toBe('pending');
    expect(initial.days['2026-08-01'].eligible).toBe(1);
    expect(initial.days['2026-08-02'].state).toBe('conforme');
    const { revision: d2RevBefore, fingerprint: d2FpBefore } = initial.days['2026-08-02'];

    setSingleDischarge(
      env,
      '2026-08-02',
      'ep-r301',
      '2026-08-02',
      '00:30',
      { id: 'dis-r301', patientName: 'Paciente D1' },
      '2026-08-04T20:00:00.000Z'
    );
    putCompleteCapture(env, 'cap-r301', {
      censusDate: '2026-08-02',
      clinicalEpisodeId: 'ep-r301',
      observedAt: '2026-08-04T20:01:00.000Z',
      runId: 'run-r301',
      captureId: 'cap-r301-group',
      receivedBy: 'nurse@example.com',
    });

    const nowAfter = new Date('2026-08-04T20:10:00.000Z');
    const incremental = await readControlMonth(env.hospital, '2026-08', nowAfter);
    const clean = await readControlMonth(env.cloneCleanSources().hospital, '2026-08', nowAfter);
    expect(incremental.days['2026-08-01'].eligible).toBe(0);
    expect(clean.days['2026-08-01'].eligible).toBe(0);
    expect(incremental.days['2026-08-01'].state).toBe('conforme');
    expect(incremental.days['2026-08-02'].revision).toBe(d2RevBefore);
    expect(incremental.days['2026-08-02'].fingerprint).toBe(d2FpBefore);
  });

  it('invalidates continuity-reconstructed D02 when anchor D01 is excluded, matching clean rebuild (R3-03)', async () => {
    const env = createControllableHospital();
    const ep = 'ep-r303-cont';
    seedEpisodeAcrossDays(env, ['2026-08-01', '2026-08-03'], ep, {
      bedId: 'H1C1',
      patientName: 'Paciente Continuidad',
      admissionDate: '2026-07-28',
    });
    putTestVerifiedContext(env, '2026-08', {
      reconstructedDays: [
        {
          date: '2026-08-02',
          reason: 'Reconstrucción documental de prueba para día intermedio.',
          evidenceHashes: ['a'.repeat(64)],
        },
      ],
    });
    const now = new Date('2026-08-05T19:00:00.000Z');
    expect((await readControlMonth(env.hospital, '2026-08', now)).days['2026-08-02'].eligible).toBe(
      1
    );

    await saveTestExclusion(env, {
      date: '2026-08-01',
      clinicalEpisodeId: ep,
      operationId: '00000000-0000-4000-8000-000000000303',
      reason: 'not_hospitalized',
      note: 'Paciente no hospitalizado el 01-08',
    });

    const afterIncremental = await readControlMonth(env.hospital, '2026-08', now);
    const afterClean = await readControlMonth(env.cloneCleanSources().hospital, '2026-08', now);
    expect(afterIncremental.days['2026-08-02'].eligible).toBe(0);
    expect(afterClean.days['2026-08-02'].eligible).toBe(0);
  });

  it('aborts and retries when an annulment arrives mid-prepare on a conforme+dirty day (R3-04)', async () => {
    const env = createControllableHospital();
    const now = new Date('2026-08-04T19:00:00.000Z');
    seedDay(env, '2026-08-01', 'ep-r304', 'C2', '2026-08-03T18:00:00.000Z');
    const initial = await readControlMonth(env.hospital, '2026-08', now);
    expect(initial.days['2026-08-01'].state).toBe('conforme');
    expect(initial.days['2026-08-01'].categorized).toBe(1);

    await saveTestExclusion(env, {
      date: '2026-08-01',
      clinicalEpisodeId: 'ep-r304',
      operationId: '00000000-0000-4000-8000-000000030401',
      reason: 'under_eight_hours',
      note: 'Exclusión temporal',
    });
    await readControlMonth(env.hospital, '2026-08', now);
    await saveTestExclusion(env, {
      date: '2026-08-01',
      clinicalEpisodeId: 'ep-r304',
      expectedRevision: 1,
      operationId: '00000000-0000-4000-8000-000000030402',
      reason: null,
      note: 'Deshacer exclusión',
    });

    env.setBeforeNextTx(async () => {
      putTestObservation(env, 'obs-2026-08-01-del', {
        eventKey: 'ev-2026-08-01',
        censusDate: '2026-08-01',
        clinicalEpisodeId: 'ep-r304',
        sourceEvaluationId: 'src-2026-08-01',
        recordedAt: '2026-08-01T23:15:00-06:00',
        capturedAt: '2026-08-04T19:01:00.000Z',
        capturedBy: 'nurse@example.com',
        runId: 'run-annul',
        author: 'Enfermera Prueba',
        isDeleted: true,
      });
      await markDatesDirty(env, ['2026-08-01'], {
        kind: 'archive-cudyr',
        operationId: 'run-annul',
        onlyMutable: true,
        now: '2026-08-04T19:01:00.000Z',
      });
    });

    const nowAfter = new Date('2026-08-04T19:05:00.000Z');
    const afterRace = await readControlMonth(env.hospital, '2026-08', nowAfter);
    const clean = await readControlMonth(env.cloneCleanSources().hospital, '2026-08', nowAfter);
    expect(afterRace.days['2026-08-01'].categorized).toBe(0);
    expect(clean.days['2026-08-01'].categorized).toBe(0);
  });

  it('detects tampered context.dailyMovements (R3-05) and missing/contradictory evidence across all collections on full read and approval (R3-06)', async () => {
    const env = createControllableHospital();
    const now = new Date('2026-10-05T19:00:00.000Z');
    seedFullMonth(env, '2026-09', 'ep-r305');
    const savedSup = await saveTestSupplement(env, {
      operationId: '00000000-0000-4000-8000-000000030601',
    });

    const base = await readFullMonth(env.hospital, '2026-09', now);
    expect(base.readIncomplete).toBe(false);
    const days = extractApprovalDays(base);
    const tryApprove = (operationId: string) =>
      approveMonthV3InTx(env, {
        month: '2026-09',
        days,
        expectedMonthRevision: base.revision,
        reason: 'Prueba de integridad completa de contexto y evidencia.',
        operationId,
      });

    // R3-05: Alter ONLY context.dailyMovements inside compressed revision doc of 2026-09-02.
    const rev2Path = dayRevisionPath('2026-09', '2026-09-02', base.days['2026-09-02'].revision);
    const origRev2 = env.docs.get(rev2Path)!.data;
    tamperDayRevisionPayload(env, '2026-09', '2026-09-02', base.days['2026-09-02'].revision, d => {
      d.context = {
        ...((d.context as Record<string, unknown>) || {}),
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
    });
    await expect(readFullMonth(env.hospital, '2026-09', now)).rejects.toMatchObject({
      code: 'data-loss',
    });
    await expect(tryApprove('op-r305-tamper-ctx')).rejects.toMatchObject({ code: 'data-loss' });
    env.put(rev2Path, origRev2);

    // R3-06 Variant A: Delete referenced supplement.
    const origSup = env.docs.get(savedSup.path)!.data;
    env.del(savedSup.path);
    expect((await readFullMonth(env.hospital, '2026-09', now)).readIncomplete).toBe(true);
    await expect(tryApprove('op-r306-missing-sup')).rejects.toMatchObject({ code: 'data-loss' });
    env.put(savedSup.path, origSup);

    // R3-06 Variant B: Delete referenced observation.
    const obsPath = observationPath('obs-2026-09-01');
    const origObs = env.docs.get(obsPath)!.data;
    env.del(obsPath);
    expect((await readFullMonth(env.hospital, '2026-09', now)).readIncomplete).toBe(true);
    await expect(tryApprove('op-r306-missing-obs')).rejects.toMatchObject({ code: 'data-loss' });
    env.put(obsPath, origObs);

    // R3-06 Variant C: Mutate observation category C2 -> A1 keeping same ID.
    tamperDoc(env, obsPath, doc => {
      (doc.evaluation as Record<string, unknown>).category = 'A1';
    });
    expect((await readFullMonth(env.hospital, '2026-09', now)).readIncomplete).toBe(true);
    await expect(tryApprove('op-r306-mutated-obs')).rejects.toMatchObject({ code: 'data-loss' });
  });

  it('prevents v3 approval from displacing a v2 official report active via unchangedFollowingMorning (R3-09) and passes fresh clock through indicator refresh (extra P2-A)', async () => {
    const env = createControllableHospital();
    seedFullMonth(env, '2026-09', 'ep-r309');
    const base = await readControlMonth(
      env.hospital,
      '2026-09',
      new Date('2026-10-05T19:00:00.000Z')
    );
    const days = extractApprovalDays(base);

    await saveTestSupplement(env, {
      operationId: '00000000-0000-4000-8000-000000030901',
      observedAt: '2026-10-05T17:00:00Z',
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    await buildTestV2OfficialReport(env, '2026-09', {
      episodes: [],
      versionOverride: 'a'.repeat(64),
      savedAt: '2026-10-06T00:00:00.000Z',
      tamperedPayload: { rows: [], coverage: [] },
    });
    await saveTestSupplement(env, {
      operationId: '00000000-0000-4000-8000-000000030902',
      fileName: 'synthetic-v2.xls',
      observedAt: '2026-10-07T17:00:00Z',
      importedAt: '2026-10-07T18:00:00.000Z',
      extraPatients: [
        {
          patientName: 'Paciente Nuevo Oct',
          document: 'ID-TEST-2',
          cells: { '2026-10-05': 'B1' },
        },
      ],
    });

    expect((await readOfficialReport(env.hospital, { month: '2026-09' })).state).toBe('ready');
    await expect(
      approveMonthV3InTx(env, {
        month: '2026-09',
        days,
        expectedMonthRevision: getMonthIndex(env, '2026-09').revision,
        reason: 'No debe desplazar v2 vigente por primera mañana sin cambios.',
        operationId: 'op-r309-block-v3-001',
        auditId: '9'.repeat(64),
        requestHash: '8'.repeat(64),
        now: '2026-10-08T19:00:00.000Z',
      })
    ).rejects.toMatchObject({ code: 'failed-precondition' });

    // Extra P2-A: Indicator refresh retries with a fresh clock when capture arrives during conflict.
    const envInd = createControllableHospital();
    seedSingleBedDay(envInd, '2026-08-01', 'ep-ind-clock', {
      patientName: 'Paciente Indicador',
      rut: '66.666.666-6',
      admissionDate: '2026-07-30',
    });
    putDailyRecord(envInd, '2026-08-02');
    let indMs = Date.parse('2026-08-03T18:00:00.000Z');
    envInd.setBeforeNextTx(async () => {
      const receivedAt = new Date(indMs + 1000).toISOString();
      indMs += 2000;
      putCompleteCapture(envInd, 'cap-ind-clock', {
        censusDate: '2026-08-02',
        clinicalEpisodeId: 'ep-ind-clock',
        observedAt: receivedAt,
        runId: 'run-ind-clock',
        captureId: 'cap-ind-clock-grp',
        receivedBy: 'nurse@example.com',
      });
      await markDatesDirty(envInd, ['2026-08-01'], {
        kind: 'archive-cudyr',
        operationId: 'run-ind-clock',
        onlyMutable: true,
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
    const env = createControllableHospital();
    const ep = 'ep-r401-first-night';
    putDailyRecord(env, '2026-10-01');
    seedSingleBedDay(env, '2026-10-02', ep, {
      patientName: 'Paciente Primera Noche',
      admissionDate: '2026-10-01',
      admissionTime: '10:00',
    });
    await saveTestSupplement(env, {
      operationId: '00000000-0000-4000-8000-000000040101',
      fileName: 'r401.xls',
      patientName: 'Paciente Primera Noche',
      document: '11111111-1',
      cells: { '2026-10-02': 'C2' },
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    const now = new Date('2026-10-05T19:00:00.000Z');
    const before = await readControlMonth(env.hospital, '2026-10', now);
    expect(before.days['2026-10-01'].eligible).toBe(1);
    expect(before.days['2026-10-01'].categorized).toBe(1);
    expect(before.days['2026-10-01'].state).toBe('conforme');

    await saveTestExclusion(env, {
      date: '2026-10-02',
      clinicalEpisodeId: ep,
      operationId: '00000000-0000-4000-8000-000000040102',
      reason: 'not_hospitalized',
      note: 'Exclusión de ancla de primera noche',
    });
    const afterInc = await readControlMonth(env.hospital, '2026-10', now);
    const afterClean = await readControlMonth(env.cloneCleanSources().hospital, '2026-10', now);
    expect(afterInc.days['2026-10-01'].eligible).toBe(0);
    expect(afterClean.days['2026-10-01'].eligible).toBe(0);
    expect(afterInc.days['2026-10-01'].state).toBe(afterClean.days['2026-10-01'].state);

    // R4-02 Half B: Sep 30 materialized conforme via Oct 01 XLS, then Oct 01 20:15 obs arrives.
    const envCross = createControllableHospital();
    const epCross = 'ep-r402-cross';
    seedEpisodeAcrossDays(envCross, ['2026-09-30', '2026-10-01'], epCross, {
      patientName: 'Paciente Frontera Conflicto',
      admissionDate: '2026-09-28',
    });
    await saveTestSupplement(envCross, {
      operationId: '00000000-0000-4000-8000-000000040201',
      fileName: 'r402-oct.xls',
      patientName: 'Paciente Frontera Conflicto',
      document: '11111111-1',
      cells: { '2026-10-01': 'C2' },
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    const sep = await readControlMonth(envCross.hospital, '2026-09', now);
    expect(sep.days['2026-09-30'].state).toBe('conforme');
    expect(sep.days['2026-09-30'].categorized).toBe(1);
    const sep30Rev = sep.days['2026-09-30'].revision;

    putTestObservation(envCross, 'obs-oct01-late-eve', {
      censusDate: '2026-10-01',
      clinicalEpisodeId: epCross,
      sourceEvaluationId: 'src-oct01-late',
      recordedAt: '2026-10-01T20:15:00-05:00',
      capturedAt: '2026-10-06T10:00:00.000Z',
      capturedBy: 'nurse@example.com',
      runId: 'run-late',
      author: 'Enf Turno',
    });
    const oct = await readControlMonth(
      envCross.hospital,
      '2026-10',
      new Date('2026-10-06T19:00:00.000Z')
    );
    expect(getMonthIndex(envCross, '2026-09').days['2026-09-30']?.revision).toBe(sep30Rev);
    expect(oct.days['2026-10-01'].categorized).toBe(0);
    expect(oct.days['2026-10-01'].state).toBe('pending');
    expect(oct.days['2026-10-01'].reason).toBe('identity_conflict');
    expect(oct.days['2026-10-01'].approvable).toBe(false);
  });

  it('rejects altered capture metadataStatus, stripped observation fields (R4-03), and deleted nextDayObservations (R4-04) on full read and approval', async () => {
    const env = createControllableHospital();
    const now = new Date('2026-10-05T19:00:00.000Z');
    seedFullMonth(env, '2026-09', 'ep-r403');
    putTestObservation(env, 'obs-2026-10-01-next', {
      censusDate: '2026-10-01',
      clinicalEpisodeId: 'ep-r403',
      sourceEvaluationId: 'src-next-oct1',
      recordedAt: '2026-10-01T20:15:00-05:00',
      capturedAt: '2026-10-02T10:00:00.000Z',
      capturedBy: 'nurse@example.com',
      runId: 'run-next',
    });
    const base = await readFullMonth(env.hospital, '2026-09', now);
    expect(base.readIncomplete).toBe(false);
    const days = extractApprovalDays(base);
    const tryApprove = (operationId: string) =>
      approveMonthV3InTx(env, {
        month: '2026-09',
        days,
        expectedMonthRevision: base.revision,
        reason: 'Prueba de digest de evidencia R4-03 y R4-04.',
        operationId,
        requestHash: '3'.repeat(64),
      });

    // R4-03 Variant 1: Mutate capture metadataStatus complete -> partial.
    const capPath = capturePath('cap-2026-09-01');
    const origCap = env.docs.get(capPath)!.data;
    tamperDoc(env, capPath, doc => {
      (doc.capture as Record<string, unknown>).metadataStatus = 'partial';
    });
    expect((await readFullMonth(env.hospital, '2026-09', now)).readIncomplete).toBe(true);
    await expect(tryApprove('op-r403-cap-partial')).rejects.toMatchObject({ code: 'data-loss' });
    env.put(capPath, origCap);

    // R4-03 Variant 2: Strip recordedAt and sourceEvaluationId from persisted observation.
    const obsPath = observationPath('obs-2026-09-01');
    const origObs = env.docs.get(obsPath)!.data;
    tamperDoc(env, obsPath, doc => {
      const ev = doc.evaluation as Record<string, unknown>;
      delete ev.recordedAt;
      delete ev.sourceEvaluationId;
    });
    expect((await readFullMonth(env.hospital, '2026-09', now)).readIncomplete).toBe(true);
    await expect(tryApprove('op-r403-obs-strip')).rejects.toMatchObject({ code: 'data-loss' });
    env.put(obsPath, origObs);

    // R4-04: Delete nextDayObservation (2026-10-01) referenced by Sep 30.
    env.del(observationPath('obs-2026-10-01-next'));
    expect((await readFullMonth(env.hospital, '2026-09', now)).readIncomplete).toBe(true);
    await expect(tryApprove('op-r404-missing-next')).rejects.toMatchObject({ code: 'data-loss' });
  });

  it('invalidates prior month via capture sourcePlacements during first materialization (R4-05) and propagates earlier discharges to sibling mutable days (R4-06)', async () => {
    const env = createControllableHospital();
    const ep = 'ep-r405-cma';
    const cmaBed = {
      R1: buildBedOccupant(ep, { patientName: 'Paciente CMA Retro', admissionDate: '2026-08-29' }),
    };
    putDailyRecord(env, '2026-08-30', { beds: cmaBed });
    setupRayenSyncRecord(env, '2026-09-02', 'run-r405', { beds: cmaBed });
    env.setBeforeNextTx(async () => {
      await archiveTestHistoryCapture(env, {
        authorityDate: '2026-09-02',
        runId: 'run-r405',
        clinicalEpisodeId: ep,
        observedAt: '2026-09-02T19:00:00.000Z',
        captureId: 'cap-r405-group-0001',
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
      });
    });
    const nowSep3 = new Date('2026-09-03T19:00:00.000Z');
    const augResult = await readControlMonth(env.hospital, '2026-08', nowSep3);
    const augClean = await readControlMonth(env.cloneCleanSources().hospital, '2026-08', nowSep3);
    expect(augResult.days['2026-08-30'].eligible).toBe(0);
    expect(augClean.days['2026-08-30'].eligible).toBe(0);

    // R4-06: Two pending days share an episode; adding a 17:15 discharge on D01 invalidates D02.
    const envDis = createControllableHospital();
    const epDis = 'ep-r406-dis';
    seedEpisodeAcrossDays(envDis, ['2026-08-01', '2026-08-02'], epDis, {
      patientName: 'Paciente Alta D1',
      rut: '22.222.222-2',
      admissionDate: '2026-07-28',
    });
    const nowDis = new Date('2026-08-04T19:00:00.000Z');
    const initDis = await readControlMonth(envDis.hospital, '2026-08', nowDis);
    expect(initDis.days['2026-08-01'].eligible).toBe(1);
    expect(initDis.days['2026-08-02'].eligible).toBe(1);

    setSingleDischarge(
      envDis,
      '2026-08-01',
      epDis,
      '2026-08-01',
      '17:15',
      { id: 'dis-d1-1715', patientName: 'Paciente Alta D1', rut: '22.222.222-2' },
      '2026-08-04T20:00:00.000Z'
    );
    const afterDis = await readControlMonth(envDis.hospital, '2026-08', nowDis);
    const cleanDis = await readControlMonth(envDis.cloneCleanSources().hospital, '2026-08', nowDis);
    expect(afterDis.days['2026-08-02'].eligible).toBe(0);
    expect(cleanDis.days['2026-08-02'].eligible).toBe(0);
    expect(afterDis.days['2026-08-02'].state).toBe('conforme');
  });

  it('clears per-day v3 approvals on subsequent v2 approval (R4-10), checks mutable continuity anchors in indicator (R4-11), and guards frozen anchor TOCTOU (R4-12)', async () => {
    const envV2 = createControllableHospital();
    seedFullMonth(envV2, '2026-09', 'ep-r410');
    const baseV3 = await readControlMonth(
      envV2.hospital,
      '2026-09',
      new Date('2026-10-05T19:00:00.000Z')
    );
    await approveMonthV3InTx(envV2, {
      month: '2026-09',
      days: extractApprovalDays(baseV3),
      expectedMonthRevision: baseV3.revision,
      reason: 'Cierre v3 inicial para probar transición coherente.',
      operationId: 'op-r410-v3-initial-01',
      auditId: '7'.repeat(64),
      requestHash: '6'.repeat(64),
    });
    await saveTestCensusApproval(envV2, {
      month: '2026-09',
      policyVersion: 2,
      expectedRevision: 1,
      operationId: 'op-r410-v2-subsequent1',
      reason: 'Aprobación v2 posterior que debe limpiar marcas v3.',
      days: Array.from({ length: 30 }, (_, i) => ({
        date: `2026-09-${String(i + 1).padStart(2, '0')}`,
        fingerprint: 'f'.repeat(64),
      })),
    });
    const afterV2 = await readControlMonth(
      envV2.hospital,
      '2026-09',
      new Date('2026-10-05T21:00:00.000Z')
    );
    expect(afterV2.official).toBeUndefined();
    expect(
      Object.values(afterV2.days as Record<string, { approved?: unknown }>).every(d => !d.approved)
    ).toBe(true);

    // R4-11: Continuity D01..D04 where D04 is open/mutable; mutating D04 invalidates indicator.
    const envInd = createControllableHospital();
    seedEpisodeAcrossDays(envInd, ['2026-08-01', '2026-08-04'], 'ep-r411-cont', {
      bedId: 'H1C1',
      patientName: 'Paciente Ancla D4',
      admissionDate: '2026-07-28',
    });
    const nowR411 = new Date('2026-08-04T19:00:00.000Z');
    const initR411 = await readControlMonth(envInd.hospital, '2026-08', nowR411);
    expect(initR411.days['2026-08-02'].eligible).toBe(1);
    expect(initR411.days['2026-08-03'].eligible).toBe(1);
    putDailyRecord(envInd, '2026-08-04', { lastUpdated: '2026-08-04T19:30:00.000Z' });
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

    // R4-12: Mutating mutable anchor D01 between initial stamp check and publish tx of D02 aborts & retries.
    const envToctou = createControllableHospital();
    seedEpisodeAcrossDays(envToctou, ['2026-08-01', '2026-08-03'], 'ep-r412-toctou', {
      bedId: 'H1C1',
      patientName: 'Paciente TOCTOU',
      admissionDate: '2026-07-28',
    });
    const nowT = new Date('2026-08-05T19:00:00.000Z');
    await readControlMonth(envToctou.hospital, '2026-08', nowT);
    patchMonthDay(envToctou, '2026-08', '2026-08-02', {
      dirty: { kind: 'manual', operationId: 'op-t', at: nowT.toISOString() },
    });
    envToctou.setBeforeNextTx(async () => {
      putDailyRecord(envToctou, '2026-08-01', { lastUpdated: '2026-08-05T19:10:00.000Z' });
    });
    const afterT = await readControlMonth(envToctou.hospital, '2026-08', nowT);
    const cleanT = await readControlMonth(envToctou.cloneCleanSources().hospital, '2026-08', nowT);
    expect(afterT.days['2026-08-02'].eligible).toBe(0);
    expect(cleanT.days['2026-08-02'].eligible).toBe(0);
  });

  it('catches discordant-category cross-month conflicts (R5-01), intra-month conflicts (R5-02), and clears conflict when predecessor is revised (R5-12)', async () => {
    const env = createControllableHospital();
    const ep = 'ep-r501-discord';
    seedEpisodeAcrossDays(env, ['2026-09-30', '2026-10-01'], ep, {
      patientName: 'Paciente Discordante',
      admissionDate: '2026-09-28',
    });
    await saveTestSupplement(env, {
      operationId: '00000000-0000-4000-8000-000000050101',
      fileName: 'r501-oct.xls',
      patientName: 'Paciente Discordante',
      document: '11111111-1',
      cells: { '2026-10-01': 'C2' },
      importedAt: '2026-10-05T18:00:00.000Z',
    });

    const sep = await readControlMonth(
      env.hospital,
      '2026-09',
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(sep.days['2026-09-30'].state).toBe('conforme');
    expect(sep.days['2026-09-30'].categorized).toBe(1);

    putTestObservation(env, 'obs-oct01-b2', {
      censusDate: '2026-10-01',
      clinicalEpisodeId: ep,
      category: 'B2',
      sourceEvaluationId: 'src-oct01-b2',
      recordedAt: '2026-10-01T20:15:00-05:00',
      capturedAt: '2026-10-06T10:00:00.000Z',
      capturedBy: 'nurse@example.com',
      runId: 'run-b2',
    });
    const nowOct6 = new Date('2026-10-06T19:00:00.000Z');
    const octConflict = await readControlMonth(env.hospital, '2026-10', nowOct6);
    expect(octConflict.days['2026-10-01'].categorized).toBe(0);
    expect(octConflict.days['2026-10-01'].state).toBe('pending');
    expect(octConflict.days['2026-10-01'].reason).toBe('identity_conflict');

    // R5-12: Resolve Sep 30 via exclusion -> Oct 01 conflict clears automatically.
    await saveTestExclusion(env, {
      date: '2026-09-30',
      clinicalEpisodeId: ep,
      operationId: '00000000-0000-4000-8000-000000051201',
      reason: 'not_hospitalized',
      note: 'Resolver atribución previa del 30-09',
    });
    await readControlMonth(env.hospital, '2026-09', nowOct6);
    const octResolved = await readControlMonth(env.hospital, '2026-10', nowOct6);
    expect(octResolved.days['2026-10-01'].state).toBe('conforme');
    expect(octResolved.days['2026-10-01'].categorized).toBe(1);
    expect(octResolved.days['2026-10-01'].approvable).toBe(true);

    // R5-02: Intra-month consecutive nights (01/10 conforme via 02/10 XLS while 02/10 open -> 02/10 gets 20:15 obs).
    const envIntra = createControllableHospital();
    const epIntra = 'ep-r502-intra';
    seedEpisodeAcrossDays(envIntra, ['2026-10-01', '2026-10-02'], epIntra, {
      patientName: 'Paciente Discordante',
      admissionDate: '2026-09-28',
    });
    await saveTestSupplement(envIntra, {
      operationId: '00000000-0000-4000-8000-000000050201',
      fileName: 'r502-oct.xls',
      patientName: 'Paciente Discordante',
      document: '11111111-1',
      cells: { '2026-10-02': 'C2' },
      observedAt: '2026-10-02T19:00:00Z',
      importedAt: '2026-10-02T19:00:00.000Z',
    });
    const day1Settled = await readControlMonth(
      envIntra.hospital,
      '2026-10',
      new Date('2026-10-02T19:30:00.000Z')
    );
    expect(day1Settled.days['2026-10-01'].state).toBe('conforme');
    expect(day1Settled.days['2026-10-01'].categorized).toBe(1);
    expect(day1Settled.days['2026-10-02'].state).toBe('open');

    putTestObservation(envIntra, 'obs-oct02-eve', {
      censusDate: '2026-10-02',
      clinicalEpisodeId: epIntra,
      sourceEvaluationId: 'src-oct02-eve',
      recordedAt: '2026-10-02T20:15:00-05:00',
      capturedAt: '2026-10-03T18:00:00.000Z',
      capturedBy: 'nurse@example.com',
      runId: 'run-oct02',
    });
    const afterDay2 = await readControlMonth(
      envIntra.hospital,
      '2026-10',
      new Date('2026-10-04T19:00:00.000Z')
    );
    expect(afterDay2.days['2026-10-01'].categorized).toBe(1);
    expect(afterDay2.days['2026-10-02'].categorized).toBe(0);
    expect(afterDay2.days['2026-10-02'].state).toBe('pending');
    expect(afterDay2.days['2026-10-02'].reason).toBe('identity_conflict');
  });

  it('catches altered capture receivedAt (R5-03), cross-day digest override (R5-04), and deleted foreign-episode nextDayObservation matched by RUT (R5-05)', async () => {
    const env = createControllableHospital();
    const now = new Date('2026-10-05T19:00:00.000Z');
    seedFullMonth(env, '2026-09', 'ep-r503', { to: 29 });
    seedSingleBedDay(env, '2026-09-30', 'ep-r503', { patientName: 'Paciente Concurrencia' });
    putTestObservation(env, 'obs-oct01-foreign-ep', {
      censusDate: '2026-10-01',
      clinicalEpisodeId: 'ep-different-stay',
      sourceEvaluationId: 'src-foreign-ep',
      recordedAt: '2026-10-01T20:15:00-05:00',
      capturedAt: '2026-10-02T10:00:00.000Z',
      capturedBy: 'nurse@example.com',
      runId: 'run-f',
      captureContexts: [
        {
          clinicalEpisodeId: 'ep-different-stay',
          section: 'census',
          bedId: 'R1',
          patientName: 'Paciente Concurrencia',
          rut: '11.111.111-1',
        },
      ],
    });
    await readControlMonth(env.hospital, '2026-09', now);

    // R5-04: Tamper day 1 capture metadataStatus BEFORE day 30 completes and rematerializes.
    const cap1Path = capturePath('cap-2026-09-01');
    const origCap1 = env.docs.get(cap1Path)!.data;
    tamperDoc(env, cap1Path, doc => {
      (doc.capture as Record<string, unknown>).metadataStatus = 'partial';
    });
    seedDay(env, '2026-09-30', 'ep-r503', 'C2', '2026-10-05T18:00:00.000Z');
    const afterDay30 = await readFullMonth(env.hospital, '2026-09', now);
    expect(afterDay30.readIncomplete).toBe(true);
    await expect(
      approveMonthV3InTx(env, {
        month: '2026-09',
        days: extractApprovalDays(afterDay30),
        expectedMonthRevision: afterDay30.revision,
        reason: 'Prueba de integridad R5-03, R5-04 y R5-05.',
        operationId: 'op-r504-disagree',
        requestHash: '4'.repeat(64),
      })
    ).rejects.toMatchObject({ code: 'data-loss' });

    // Clean fresh month for R5-03 (receivedAt) and R5-05 (foreign-episode nextDayObs deletion).
    const envClean = env.cloneCleanSources();
    envClean.put(cap1Path, origCap1);
    const cleanFull = await readFullMonth(envClean.hospital, '2026-09', now);
    expect(cleanFull.readIncomplete).toBe(false);
    const tryApproveClean = (operationId: string) =>
      approveMonthV3InTx(envClean, {
        month: '2026-09',
        days: extractApprovalDays(cleanFull),
        expectedMonthRevision: cleanFull.revision,
        reason: 'Prueba de integridad R5-03 y R5-05.',
        operationId,
        requestHash: '5'.repeat(64),
      });

    tamperDoc(envClean, cap1Path, { receivedAt: '2026-09-02T10:00:00.000Z' });
    expect((await readFullMonth(envClean.hospital, '2026-09', now)).readIncomplete).toBe(true);
    await expect(tryApproveClean('op-r503-recv')).rejects.toMatchObject({ code: 'data-loss' });
    envClean.put(cap1Path, origCap1);

    envClean.del(observationPath('obs-oct01-foreign-ep'));
    expect((await readFullMonth(envClean.hospital, '2026-09', now)).readIncomplete).toBe(true);
    await expect(tryApproveClean('op-r505-foreign')).rejects.toMatchObject({ code: 'data-loss' });
  });

  describe('Round 5 continuity, Pass B promotion and TOCTOU invariants', () => {
    it('reconciles conforme first-night dependsOnRevisions on benign anchor closure (R5-06)', async () => {
      const env = createControllableHospital();
      const ep = 'ep-r506-fn';
      putDailyRecord(env, '2026-10-01');
      seedSingleBedDay(env, '2026-10-02', ep, {
        patientName: 'Paciente R506',
        admissionDate: '2026-10-01',
        admissionTime: '10:00',
      });
      await saveTestSupplement(env, {
        operationId: '00000000-0000-4000-8000-000000050601',
        fileName: 'r506.xls',
        patientName: 'Paciente R506',
        document: '11111111-1',
        cells: { '2026-10-02': 'C2' },
        observedAt: '2026-10-02T19:00:00Z',
        importedAt: '2026-10-02T19:00:00.000Z',
      });

      const step1 = await readControlMonth(
        env.hospital,
        '2026-10',
        new Date('2026-10-02T19:30:00.000Z')
      );
      expect(step1.days['2026-10-01'].state).toBe('conforme');
      expect(step1.days['2026-10-01'].revision).toBe(1);
      expect(step1.days['2026-10-02'].state).toBe('open');

      seedEpisodeObsAndCapture(env, {
        suffix: '2026-10-02',
        censusDate: '2026-10-02',
        clinicalEpisodeId: ep,
        recordedAt: '2026-10-03T01:00:00-05:00',
        observedAt: '2026-10-04T18:00:00.000Z',
        capturedAt: '2026-10-03T18:00:00.000Z',
        runId: 'run-02',
        receivedBy: 'nurse@example.com',
      });
      seedEmptyMonthDays(env, '2026-10', { from: 3 });

      const nowNov = new Date('2026-11-05T19:00:00.000Z');
      const fullOct = await readControlMonth(env.hospital, '2026-10', nowNov);
      expect(fullOct.days['2026-10-01'].revision).toBe(1);
      expect(fullOct.days['2026-10-02'].state).toBe('conforme');
      const indNov = await readIndicatorSummary(env.hospital, { throughMonth: '2026-11' }, nowNov);
      expect(indNov.months['2026-10'].state).toBe('ready');

      const octApproval = await approveMonthV3InTx<{ persisted: boolean }>(env, {
        month: '2026-10',
        days: extractApprovalDays(fullOct),
        expectedMonthRevision: fullOct.revision,
        reason: 'Cierre oficial octubre tras cierre benigno de ancla 02/10.',
        operationId: 'op-r506-approve-oct',
        auditId: '1'.repeat(64),
        now: '2026-11-05T20:00:00.000Z',
      });
      expect(octApproval.persisted).toBe(true);
    });

    it('loads D+1 neighbor for Pass B promoted days when an earlier mutable day gains a discharge (R5-07)', async () => {
      const env = createControllableHospital();
      const ep = 'ep-r507-prom';
      seedSingleBedDay(env, '2026-08-29', 'ep-r507-other', {
        bedId: 'R2',
        patientName: 'Paciente Otro 29',
        rut: '44.444.444-4',
        admissionDate: '2026-08-28',
      });
      seedSingleBedDay(env, '2026-08-31', ep, {
        patientName: 'Paciente R507',
        rut: '33.333.333-3',
        admissionDate: '2026-08-28',
      });
      setSingleDischarge(
        env,
        '2026-09-01',
        ep,
        '2026-09-01',
        '11:00',
        { id: 'dis-sep1-1100', patientName: 'Paciente R507', rut: '33.333.333-3' },
        '2026-09-01T19:00:00.000Z'
      );
      const now = new Date('2026-09-03T19:00:00.000Z');
      await readControlMonth(env.hospital, '2026-08', now);

      setSingleDischarge(
        env,
        '2026-08-29',
        ep,
        '2026-08-29',
        '14:00',
        { id: 'dis-aug29-1400', patientName: 'Paciente R507', rut: '33.333.333-3' },
        '2026-09-03T20:00:00.000Z'
      );
      const inc = await readControlMonth(env.hospital, '2026-08', now);
      const clean = await readControlMonth(env.cloneCleanSources().hospital, '2026-08', now);
      expect(inc.days['2026-08-31'].review).toBe(1);
      expect(clean.days['2026-08-31'].review).toBe(1);
      expect(inc.days['2026-08-31'].state).toBe('pending');
    });

    it('propagates a late discharge on conforme D01 to mutable D02 while keeping D01 frozen (R5-08)', async () => {
      const env = createControllableHospital();
      const now = new Date('2026-08-04T19:00:00.000Z');
      seedDay(env, '2026-08-01', 'ep-r508', 'C2', '2026-08-03T18:00:00.000Z');
      seedSingleBedDay(env, '2026-08-02', 'ep-r508', { patientName: 'Paciente Concurrencia' });
      const init = await readControlMonth(env.hospital, '2026-08', now);
      expect(init.days['2026-08-01'].state).toBe('conforme');
      expect(init.days['2026-08-02'].state).toBe('pending');
      expect(init.days['2026-08-02'].eligible).toBe(1);
      const d1Rev = init.days['2026-08-01'].revision;

      setSingleDischarge(
        env,
        '2026-08-01',
        'ep-r508',
        '2026-08-01',
        '17:15',
        { id: 'dis-r508-1715', patientName: 'Paciente Concurrencia' },
        '2026-08-04T20:00:00.000Z'
      );
      const inc = await readControlMonth(env.hospital, '2026-08', now);
      const clean = await readControlMonth(env.cloneCleanSources().hospital, '2026-08', now);
      expect(inc.days['2026-08-01'].revision).toBe(d1Rev);
      expect(inc.days['2026-08-02'].eligible).toBe(0);
      expect(clean.days['2026-08-02'].eligible).toBe(0);
      expect(inc.days['2026-08-02'].state).toBe('conforme');
    });

    it('closes TOCTOU when a mutable continuity anchor is also D+1 of a dirty continuity day (R5-13)', async () => {
      const env = createControllableHospital();
      seedEpisodeAcrossDays(env, ['2026-08-01', '2026-08-03'], 'ep-r513', {
        bedId: 'H1C1',
        patientName: 'Paciente R513',
        admissionDate: '2026-07-28',
      });
      const now = new Date('2026-08-05T19:00:00.000Z');
      await readControlMonth(env.hospital, '2026-08', now);
      patchMonthDay(env, '2026-08', '2026-08-02', {
        dirty: { kind: 'manual', operationId: 'op-13', at: now.toISOString() },
      });
      onDailyRecordFullRead(env, '2026-08-03', count => {
        if (count === 1) {
          putDailyRecord(env, '2026-08-03', { lastUpdated: '2026-08-05T19:20:00.000Z' });
        }
      });
      const inc = await readControlMonth(env.hospital, '2026-08', now);
      const clean = await readControlMonth(env.cloneCleanSources().hospital, '2026-08', now);
      expect(inc.days['2026-08-02'].eligible).toBe(0);
      expect(clean.days['2026-08-02'].eligible).toBe(0);
    });
  });

  describe('Round 6 transaction, Pass B promotion and continuity invariants', () => {
    it('prevents orphan tx.create when D02 mutates between metadata check and reconcile (R6-01)', async () => {
      const env = createControllableHospital();
      const ep = 'ep-r601-orphan';
      putDailyRecord(env, '2026-10-01');
      seedSingleBedDay(env, '2026-10-02', ep, {
        patientName: 'Paciente R601',
        admissionDate: '2026-10-01',
        admissionTime: '10:00',
      });
      await saveTestSupplement(env, {
        operationId: '00000000-0000-4000-8000-000000060101',
        fileName: 'r601.xls',
        patientName: 'Paciente R601',
        document: '11111111-1',
        cells: { '2026-10-02': 'C2' },
        observedAt: '2026-10-02T19:00:00Z',
        importedAt: '2026-10-02T19:00:00.000Z',
      });
      await readControlMonth(env.hospital, '2026-10', new Date('2026-10-02T19:30:00.000Z'));

      seedEpisodeObsAndCapture(env, {
        suffix: 'r601-02',
        censusDate: '2026-10-02',
        clinicalEpisodeId: ep,
        recordedAt: '2026-10-03T01:00:00-05:00',
        observedAt: '2026-10-04T18:00:00.000Z',
        capturedAt: '2026-10-03T18:00:00.000Z',
        runId: 'run-r601',
        receivedBy: 'nurse@example.com',
      });
      onDailyRecordFullRead(env, '2026-10-02', count => {
        if (count === 1) {
          patchDailyRecord(env, '2026-10-02', { lastUpdated: '2026-10-03T05:00:00.000Z' });
        }
      });
      const res = await readControlMonth(
        env.hospital,
        '2026-10',
        new Date('2026-10-05T19:00:00.000Z')
      );
      expect(res.days['2026-10-02'].state).toBe('conforme');
      expect(res.days['2026-10-01'].state).toBe('conforme');
    });

    it('purges stale Pass-A movements on Pass-B promotion when D30 discharge is removed mid-flight (R6-02)', async () => {
      const env = createControllableHospital();
      const ep = 'ep-r602-passb';
      seedSingleBedDay(env, '2026-08-29', 'ep-r602-other', {
        bedId: 'R2',
        patientName: 'Otro R602',
        rut: '44.444.444-4',
        admissionDate: '2026-08-25',
      });
      putDailyRecord(env, '2026-08-30', {
        beds: {
          R1: buildBedOccupant(ep, {
            patientName: 'Paciente R602',
            rut: '22.222.222-2',
            admissionDate: '2026-08-25',
          }),
          R3: buildBedOccupant('ep-r602-other-30', {
            bedId: 'R3',
            patientName: 'Otro R602 D30',
            rut: '55.555.555-5',
            admissionDate: '2026-08-25',
          }),
        },
        discharges: [
          buildDischarge(ep, '2026-08-30', '15:00', {
            id: 'dis-r602-30',
            patientName: 'Paciente R602',
            rut: '22.222.222-2',
          }),
        ],
      });
      const now = new Date('2026-09-02T19:00:00.000Z');
      await readControlMonth(env.hospital, '2026-08', now);

      setSingleDischarge(
        env,
        '2026-08-29',
        ep,
        '2026-08-29',
        '14:00',
        { id: 'dis-r602-29', patientName: 'Paciente R602', rut: '22.222.222-2' },
        '2026-09-02T20:00:00.000Z'
      );
      onDailyRecordFullRead(env, '2026-08-30', count => {
        if (count === 2) {
          setDayDischarges(env, '2026-08-30', [], '2026-09-02T20:05:00.000Z');
        }
      });
      const inc = await readControlMonth(env.hospital, '2026-08', now);
      const clean = await readControlMonth(env.cloneCleanSources().hospital, '2026-08', now);
      expect(inc.days['2026-08-30'].review).toBe(0);
      expect(clean.days['2026-08-30'].review).toBe(0);
      expect(inc.days['2026-08-30'].excluded).toBe(clean.days['2026-08-30'].excluded);
    });

    it('loads newly discovered frozen sibling days when sin_censo D02 gains a census for an existing episode (R6-03)', async () => {
      const env = createControllableHospital();
      const ep = 'ep-r603-newep';
      const now = new Date('2026-08-05T19:00:00.000Z');
      seedDay(env, '2026-08-01', ep, 'C2', '2026-08-04T18:00:00.000Z');
      await readControlMonth(env.hospital, '2026-08', now);

      seedDay(env, '2026-08-02', ep, 'C2', '2026-08-04T18:00:00.000Z');
      setSingleDischarge(
        env,
        '2026-08-01',
        ep,
        '2026-08-01',
        '17:15',
        { id: 'dis-r603-01', bedId: 'H1C1', bedName: 'H1C1', patientName: 'Paciente Concurrencia' },
        '2026-08-05T20:00:00.000Z'
      );
      const inc = await readControlMonth(env.hospital, '2026-08', now);
      const clean = await readControlMonth(env.cloneCleanSources().hospital, '2026-08', now);
      expect(inc.days['2026-08-01'].eligible).toBe(1);
      expect(inc.days['2026-08-02'].eligible).toBe(0);
      expect(inc.days['2026-08-02'].excluded).toBe(1);
      expect(clean.days['2026-08-02'].eligible).toBe(0);
    });

    it('evaluates continuity anchors with live movements and validates episodeSourceStamps in approval tx (R6-04, R6-05)', async () => {
      const env = createControllableHospital();
      const ep = 'ep-r604-cont';
      seedDay(env, '2026-09-01', ep, 'C2', '2026-09-05T18:00:00.000Z');
      seedDay(env, '2026-09-03', ep, 'C2', '2026-09-05T18:00:00.000Z');
      seedEmptyMonthDays(env, '2026-09', { from: 4 });
      const ev = putTestContextEvidence(env, { ok: true });
      putTestVerifiedContext(env, '2026-09', {
        updatedAt: '2026-10-05T10:00:00.000Z',
        files: [{ name: ev.name, sha256: ev.sha256, byteLength: ev.byteLength }],
        reconstructedDays: [
          {
            date: '2026-09-02',
            reason: 'Reconstrucción documental de prueba entre D01 y D03.',
            evidenceHashes: [ev.sha256],
          },
        ],
      });
      seedEpisodeObsAndCapture(env, {
        suffix: 'r604-02',
        censusDate: '2026-09-02',
        clinicalEpisodeId: ep,
        recordedAt: '2026-09-03T01:00:00-05:00',
        observedAt: '2026-09-04T18:00:00.000Z',
        runId: 'run-r604',
        receivedBy: 'nurse@example.com',
      });
      const now = new Date('2026-10-05T19:00:00.000Z');
      const before = await readControlMonth(env.hospital, '2026-09', now);
      expect(before.days['2026-09-02'].eligible).toBe(1);
      expect(before.days['2026-09-02'].approvable).toBe(true);

      setSingleDischarge(
        env,
        '2026-09-01',
        ep,
        '2026-09-01',
        '17:15',
        { id: 'dis-r604-01', bedId: 'H1C1', bedName: 'H1C1', patientName: 'Paciente Concurrencia' },
        '2026-10-05T19:10:00.000Z'
      );
      await expect(
        approveMonthV3InTx(env, {
          month: '2026-09',
          days: extractApprovalDays(before),
          expectedRevision: 1,
          expectedMonthRevision: before.revision,
          reason: 'Intento de cierre tras alta en D01 sin recargar.',
          operationId: 'op-r605-stale-approve',
          auditId: '3'.repeat(64),
          requestHash: '4'.repeat(64),
          now: '2026-10-05T19:15:00.000Z',
        })
      ).rejects.toMatchObject({ code: 'aborted' });

      const after = await readControlMonth(env.hospital, '2026-09', now);
      const clean = await readControlMonth(env.cloneCleanSources().hospital, '2026-09', now);
      expect(after.days['2026-09-02'].eligible).toBe(0);
      expect(clean.days['2026-09-02'].eligible).toBe(0);
    });
  });

  describe('Round 6 cross-month conflict and backing evidence invariants', () => {
    it('detects cross-month conflict against Policy v2 official report and aligns archiveState (R6-06, R6-15)', async () => {
      const env = createControllableHospital();
      const ep = 'ep-r606-v2';
      seedSingleBedDay(env, '2026-10-01', ep, {
        patientName: 'Paciente R606',
        admissionDate: '2026-09-25',
      });
      await buildTestV2OfficialReport(env, '2026-09', {
        encoding: 'gzip-json',
        rows: [
          {
            date: '2026-09-30',
            clinicalEpisodeId: ep,
            rut: '11.111.111-1',
            monthlyEvidence: { sourceDate: '2026-10-01', state: 'found', category: 'C2' },
            evaluation: { category: 'C2', source: 'Eloísa · informe mensual' },
          },
        ],
      });
      seedEpisodeObsAndCapture(env, {
        suffix: 'r606-b2',
        censusDate: '2026-10-01',
        clinicalEpisodeId: ep,
        category: 'B2',
        recordedAt: '2026-10-01T20:15:00-05:00',
        observedAt: '2026-10-03T18:00:00.000Z',
        runId: 'run-r606',
        receivedBy: 'nurse@example.com',
      });

      const octFromV2 = await readControlMonth(
        env.hospital,
        '2026-10',
        new Date('2026-10-05T19:00:00.000Z')
      );
      expect(octFromV2.days['2026-10-01'].state).toBe('pending');
      expect(octFromV2.days['2026-10-01'].reason).toBe('identity_conflict');
      expect(octFromV2.days['2026-10-01'].archiveState).toBe('pending');
    });

    it('detects missing v3 predecessor revision and refreshes cross-month conflict in indicator summary (R6-06, R6-14)', async () => {
      const env = createControllableHospital();
      const ep = 'ep-r606-v3';
      seedEpisodeAcrossDays(env, ['2026-09-30', '2026-10-01'], ep, {
        patientName: 'Paciente R606V3',
        admissionDate: '2026-09-25',
      });
      await saveTestSupplement(env, {
        operationId: '00000000-0000-4000-8000-000000060601',
        fileName: 'r606.xls',
        patientName: 'Paciente R606V3',
        document: '11111111-1',
        cells: { '2026-10-01': 'C2' },
        observedAt: '2026-10-03T18:00:00Z',
        importedAt: '2026-10-03T18:00:00.000Z',
      });
      const now = new Date('2026-10-05T19:00:00.000Z');
      await readControlMonth(env.hospital, '2026-09', now);
      seedEpisodeObsAndCapture(env, {
        suffix: 'r606v3',
        censusDate: '2026-10-01',
        clinicalEpisodeId: ep,
        recordedAt: '2026-10-01T20:15:00-05:00',
        observedAt: '2026-10-03T18:00:00.000Z',
        runId: 'run-r606v3',
        receivedBy: 'nurse@example.com',
      });

      const sep30RevPath = dayRevisionPath('2026-09', '2026-09-30', 1);
      const savedRevSep30 = env.docs.get(sep30RevPath)!.data;
      env.del(sep30RevPath);
      await expect(readControlMonth(env.hospital, '2026-10', now)).rejects.toMatchObject({
        code: 'data-loss',
      });

      env.put(sep30RevPath, savedRevSep30);
      const octConflicted = await readControlMonth(env.hospital, '2026-10', now);
      expect(octConflicted.days['2026-10-01'].reason).toBe('identity_conflict');
      expect(octConflicted.days['2026-10-01'].archiveState).toBe('pending');

      await saveTestExclusion(env, {
        date: '2026-09-30',
        clinicalEpisodeId: ep,
        reason: 'not_hospitalized',
        note: 'Exclusión de prueba para resolver R6-14 en octubre.',
        operationId: '00000000-0000-4000-8000-000000061401',
      });
      await readControlMonth(env.hospital, '2026-09', now);
      const indOct = await readIndicatorSummary(env.hospital, { throughMonth: '2026-10' }, now);
      expect(indOct.months['2026-10'].state).toBe('ready');
      expect(indOct.months['2026-10'].categorized).toBe(1);
    });

    it('verifies backing binary supplement/evidence files and exported audit fields in full read (R6-07, R6-08)', async () => {
      const env = createControllableHospital();
      const ep = 'ep-r607-aud';
      seedDay(env, '2026-10-01', ep, 'C2', '2026-10-04T18:00:00.000Z');
      const savedSup = await saveTestSupplement(env, {
        operationId: '00000000-0000-4000-8000-000000060701',
        fileName: 'r607.xls',
        patientName: 'Paciente R606V3',
        document: '11111111-1',
        cells: { '2026-10-01': 'C2' },
        observedAt: '2026-10-03T18:00:00Z',
        importedAt: '2026-10-03T18:00:00.000Z',
      });
      const suppFileSha = (savedSup.doc.file as { sha256: string }).sha256;
      const ev = putTestContextEvidence(env, { ctx: 'r607' }, 'ev07.json');
      putTestVerifiedContext(env, '2026-10', {
        updatedAt: '2026-10-04T10:00:00.000Z',
        files: [{ name: ev.name, sha256: ev.sha256, byteLength: ev.byteLength }],
        reconstructedDays: [
          {
            date: '2026-10-02',
            reason: 'Reconstrucción documental de prueba para verificar cudyrContextEvidence.',
            evidenceHashes: [ev.sha256],
          },
        ],
      });
      await saveTestDischargeCorrection(env, {
        clinicalEpisodeId: ep,
        authorityDate: '2026-10-01',
        actualDischarge: { date: '2026-10-02', time: '14:00' },
        reason: 'Corrección de alta real para verificar digest de auditoría R6-08.',
        operationId: '00000000-0000-4000-8000-000000060801',
      });

      const now = new Date('2026-10-05T19:00:00.000Z');
      expect((await readFullMonth(env.hospital, '2026-10', now)).readIncomplete).toBe(false);

      const assertTamperCausesIncomplete = async (path: string, mutate: () => void) => {
        const saved = env.docs.get(path)!.data;
        mutate();
        expect((await readFullMonth(env.hospital, '2026-10', now)).readIncomplete).toBe(true);
        env.put(path, saved);
      };

      const suppFilePath = `${HOSPITAL_PATH}/cudyrSupplementFiles/${suppFileSha}`;
      await assertTamperCausesIncomplete(suppFilePath, () => env.del(suppFilePath));
      await assertTamperCausesIncomplete(ev.path, () => env.del(ev.path));
      await assertTamperCausesIncomplete(observationPath('obs-2026-10-01'), () =>
        tamperDoc(env, observationPath('obs-2026-10-01'), {
          firstCapturedBy: 'tampered@example.com',
        })
      );
      await assertTamperCausesIncomplete(capturePath('cap-2026-10-01'), () =>
        tamperDoc(env, capturePath('cap-2026-10-01'), { receivedBy: 'tampered@example.com' })
      );
      const corrPath = findDocPath(env, '/cudyrDischargeCorrections/');
      await assertTamperCausesIncomplete(corrPath, () =>
        tamperDoc(env, corrPath, { previousDischarge: { date: '2026-10-01', time: '09:00' } })
      );
    });
  });
});
