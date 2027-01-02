import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  ADMIN_ACTOR,
  archiveTestHistoryCapture,
  buildBedOccupant,
  buildCudyrEvalScore,
  buildDischarge,
  buildTestV2OfficialReport,
  buildVerifiedContextEntry,
  capturePath,
  createControllableHospital,
  dayRevisionPath,
  extractApprovalDays,
  extractKnownDays,
  findDocPath,
  getMonthIndex,
  HOSPITAL_PATH,
  markDatesDirty,
  monthIndexPath,
  observationPath,
  officialReportPath,
  onDailyRecordFullRead,
  patchMonthDay,
  patchMonthIndex,
  putCompleteCapture,
  putDailyRecord,
  putTestContextEvidence,
  putTestObservation,
  putTestVerifiedContext,
  readControlMonth,
  readFullMonth,
  saveTestCensusApproval,
  saveTestDischargeCorrection,
  saveTestSupplement,
  seedDay,
  seedEmptyMonthDays,
  seedEpisodeAcrossDays,
  seedEpisodeObsAndCapture,
  seedObservedBedDay,
  seedObservedMonth,
  seedSingleBedDay,
  setDayDischarges,
  setSingleDischarge,
  setupRayenSyncRecord,
  tamperDayRevisionPayload,
  tamperDoc,
} from '@/tests/support/cudyrMonthStoreHospital';

const require = createRequire(import.meta.url);
const { readMonthProjection } = require('../../../functions/lib/cudyr/cudyrMonthStore.js');
const {
  readIndicatorSummary,
  readRecoveryPlan,
} = require('../../../functions/lib/cudyr/cudyrMonthQueries.js');
const { dischargeKey } = require('../../../functions/lib/cudyr/cudyrDischargeContract.js');
const { canonicalDigest } = require('../../../functions/lib/cudyr/cudyrSupplementContract.js');
const { daySummaryDigest } = require('../../../functions/lib/cudyr/cudyrMonthPayloadCodec.js');
const engine = require('../../../functions/lib/generated/cudyrProjectionEngine.cjs');

describe('cudyrMonthStore: atribución nocturna, altas tardías y aprobación concurrente', () => {
  it('restores continuity after removing anchor discharge (R7-01), reconciles first-night recovery with live D02 discharge (R7-02), discovers frozen siblings for captureContexts on empty census (R7-03), loads corrections for Pass-B episodes (R7-04), and handles corrupt gzip payloads cleanly (R7-15)', async () => {
    // R7-01: Exclude D02 via 17:15 discharge on D01, then REMOVE discharge -> D02 recovers 1 eligible.
    const env01 = createControllableHospital();
    const ep01 = 'ep-r701-cont';
    seedDay(env01, '2026-09-01', ep01, 'C2', '2026-09-05T18:00:00.000Z');
    seedDay(env01, '2026-09-03', ep01, 'C2', '2026-09-05T18:00:00.000Z');
    const now01 = new Date('2026-09-06T19:00:00.000Z');
    expect(
      (await readControlMonth(env01.hospital, '2026-09', now01)).days['2026-09-02'].eligible
    ).toBe(1);
    setSingleDischarge(
      env01,
      '2026-09-01',
      ep01,
      '2026-09-01',
      '17:15',
      { id: 'dis-r701-01', bedId: 'H1C1', bedName: 'H1C1', patientName: 'Paciente Concurrencia' },
      '2026-09-06T19:10:00.000Z'
    );
    expect(
      (await readControlMonth(env01.hospital, '2026-09', now01)).days['2026-09-02'].eligible
    ).toBe(0);
    setDayDischarges(env01, '2026-09-01', [], '2026-09-06T19:20:00.000Z');
    const r01Restored = await readControlMonth(env01.hospital, '2026-09', now01);
    const r01Clean = await readControlMonth(env01.cloneCleanSources().hospital, '2026-09', now01);
    expect(r01Restored.days['2026-09-02'].eligible).toBe(1);
    expect(r01Clean.days['2026-09-02'].eligible).toBe(1);

    // R7-02: First-night recovered D01 + conforme D02 -> add 00:30 discharge on D02 -> D01 drops to 0.
    const env02 = createControllableHospital();
    const ep02 = 'ep-r702-fn';
    seedSingleBedDay(env02, '2026-10-02', ep02, {
      patientName: 'Paciente R702',
      admissionDate: '2026-10-01',
      admissionTime: '10:00',
    });
    seedEpisodeObsAndCapture(env02, {
      suffix: 'r702-02',
      censusDate: '2026-10-02',
      clinicalEpisodeId: ep02,
      recordedAt: '2026-10-03T01:00:00-05:00',
      observedAt: '2026-10-03T18:00:00.000Z',
      runId: 'run-r702',
    });
    await saveTestSupplement(env02, {
      operationId: '00000000-0000-4000-8000-000000070201',
      fileName: 'r702.xls',
      patientName: 'Paciente R702',
      document: '11111111-1',
      cells: { '2026-10-02': 'C2' },
      observedAt: '2026-10-03T18:00:00Z',
      importedAt: '2026-10-03T18:00:00.000Z',
    });
    const now02 = new Date('2026-10-05T19:00:00.000Z');
    const r02Before = await readControlMonth(env02.hospital, '2026-10', now02);
    expect(r02Before.days['2026-10-01'].eligible).toBe(1);
    expect(r02Before.days['2026-10-02'].state).toBe('conforme');
    setSingleDischarge(
      env02,
      '2026-10-02',
      ep02,
      '2026-10-02',
      '00:30',
      { id: 'dis-r702-02', patientName: 'Paciente R702' },
      '2026-10-05T19:10:00.000Z'
    );
    const r02After = await readControlMonth(env02.hospital, '2026-10', now02);
    const r02Clean = await readControlMonth(env02.cloneCleanSources().hospital, '2026-10', now02);
    expect(r02After.days['2026-10-01'].eligible).toBe(0);
    expect(r02Clean.days['2026-10-01'].eligible).toBe(0);

    // R7-03: Empty-census D02 gains episode ONLY via captureContexts while frozen D01 has 17:15 discharge.
    const env03 = createControllableHospital();
    const ep03 = 'ep-r703-ctx';
    seedDay(env03, '2026-08-01', ep03, 'C2', '2026-08-04T18:00:00.000Z');
    putDailyRecord(env03, '2026-08-02');
    const now03 = new Date('2026-08-05T19:00:00.000Z');
    await readControlMonth(env03.hospital, '2026-08', now03);
    patchMonthDay(env03, '2026-08', '2026-08-02', {
      dirty: { kind: 'capture', operationId: 'op-703', at: now03.toISOString() },
    });
    const ctx03 = [
      {
        clinicalEpisodeId: ep03,
        patientName: 'Paciente Concurrencia',
        rut: '11.111.111-1',
        bedId: 'H1C1',
        bedName: 'H1C1',
        modality: 'hospitalizacion',
        group: 'media',
        admissionDate: '2026-07-30',
        admissionTime: '08:00',
      },
    ];
    seedEpisodeObsAndCapture(env03, {
      suffix: 'r703-02',
      censusDate: '2026-08-02',
      clinicalEpisodeId: ep03,
      recordedAt: '2026-08-03T01:00:00-06:00',
      observedAt: '2026-08-04T18:00:00.000Z',
      runId: 'run-r703',
      obsCaptureContexts: ctx03,
      capCaptureContexts: ctx03,
    });
    setSingleDischarge(
      env03,
      '2026-08-01',
      ep03,
      '2026-08-01',
      '17:15',
      { id: 'dis-r703-01', bedId: 'H1C1', bedName: 'H1C1', patientName: 'Paciente Concurrencia' },
      '2026-08-05T19:30:00.000Z'
    );
    const inc03 = await readControlMonth(env03.hospital, '2026-08', now03);
    const clean03 = await readControlMonth(env03.cloneCleanSources().hospital, '2026-08', now03);
    expect(inc03.days['2026-08-02'].eligible).toBe(0);
    expect(clean03.days['2026-08-02'].eligible).toBe(0);

    // R7-04: Pass B promoted D30 gains a new episode R4 with pre-existing discharge correction to 31/08.
    const env04 = createControllableHospital();
    const ep04Shared = 'ep-r704-shared';
    const ep04New = 'ep-r704-new';
    const bed30Init = {
      R1: buildBedOccupant(ep04Shared, {
        patientName: 'Shared 30',
        rut: '22.222.222-2',
        admissionDate: '2026-08-25',
      }),
    };
    const bed30NewR4 = {
      R4: buildBedOccupant(ep04New, {
        bedId: 'R4',
        patientName: 'Nuevo R4',
        rut: '77.777.777-7',
        admissionDate: '2026-08-25',
      }),
    };
    seedSingleBedDay(env04, '2026-08-29', 'ep-r704-o29', {
      bedId: 'R2',
      patientName: 'Otro 29',
      rut: '44.444.444-4',
      admissionDate: '2026-08-25',
    });
    putDailyRecord(env04, '2026-08-30', { beds: bed30Init });
    putDailyRecord(env04, '2026-09-01', { beds: bed30NewR4 });
    await saveTestDischargeCorrection(env04, {
      clinicalEpisodeId: ep04New,
      authorityDate: '2026-09-01',
      actualDischarge: { date: '2026-08-31', time: '14:00' },
      reason: 'Alta real del episodio R4 verificada el 31/08 a las 14:00.',
      operationId: '00000000-0000-4000-8000-000000070401',
    });
    const now04 = new Date('2026-09-02T19:00:00.000Z');
    await readControlMonth(env04.hospital, '2026-08', now04);
    setSingleDischarge(
      env04,
      '2026-08-29',
      ep04Shared,
      '2026-08-29',
      '14:00',
      { id: 'dis-r704-29', patientName: 'Shared 30', rut: '22.222.222-2' },
      '2026-09-02T20:00:00.000Z'
    );
    onDailyRecordFullRead(env04, '2026-08-30', count => {
      if (count === 2) {
        putDailyRecord(env04, '2026-08-30', {
          lastUpdated: '2026-09-02T20:05:00.000Z',
          beds: { ...bed30Init, ...bed30NewR4 },
          discharges: [
            buildDischarge(ep04New, '2026-08-30', '10:00', {
              id: 'dis-r704-r4',
              bedId: 'R4',
              bedName: 'R4',
              patientName: 'Nuevo R4',
              rut: '77.777.777-7',
            }),
          ],
        });
      }
    });
    const inc04 = await readControlMonth(env04.hospital, '2026-08', now04);
    const clean04 = await readControlMonth(env04.cloneCleanSources().hospital, '2026-08', now04);
    expect(inc04.days['2026-08-30'].eligible).toBe(1);
    expect(clean04.days['2026-08-30'].eligible).toBe(1);
    expect(inc04.days['2026-08-30'].state).toBe('pending');

    // R7-15: Corrupt gzip self-heals on mutable revision and fails data-loss on conforme.
    if (env04.docs.has(dayRevisionPath('2026-08', '2026-08-30', 2))) {
      tamperDayRevisionPayload(env04, '2026-08', '2026-08-30', 2, Buffer.from('bad-gzip'));
      const healed15 = await readControlMonth(env04.hospital, '2026-08', now04);
      expect(healed15.days['2026-08-30'].revision).toBeGreaterThan(2);
    }
    tamperDayRevisionPayload(env03, '2026-08', '2026-08-01', 1, Buffer.from('bad-gzip'));
    await expect(readControlMonth(env03.hospital, '2026-08', now03)).rejects.toMatchObject({
      code: 'data-loss',
    });
  });

  it('catches evaluationScores evening attribution conflict (R7-05), guards concurrent v2 prevMonth publish (R7-06), verifies v2 report digest (R7-07), and rejects missing capture observations or correction audit from initial materialization (R7-08)', async () => {
    const env05 = createControllableHospital();
    const ep05 = 'ep-r705-evalscore';
    seedSingleBedDay(env05, '2026-10-01', ep05, {
      patientName: 'Paciente R705',
      admissionDate: '2026-09-25',
      evaluationScores: buildCudyrEvalScore('C2', '2026-10-01T20:15:00-05:00'),
    });
    const { doc: v2Doc05, payload: v2Payload05 } = await buildTestV2OfficialReport(
      env05,
      '2026-09',
      {
        put: false,
        rows: [
          {
            date: '2026-09-30',
            clinicalEpisodeId: ep05,
            rut: '11.111.111-1',
            monthlyEvidence: { sourceDate: '2026-10-01', state: 'found', category: 'C2' },
            evaluation: { category: 'C2', source: 'Eloísa · informe mensual' },
          },
        ],
      }
    );
    const now05 = new Date('2026-10-05T19:00:00.000Z');
    env05.setBeforeNextTx(async () => {
      env05.put(officialReportPath('2026-09'), v2Doc05);
    });
    const octR705 = await readControlMonth(env05.hospital, '2026-10', now05);
    expect(octR705.days['2026-10-01'].state).toBe('pending');
    expect(octR705.days['2026-10-01'].reason).toBe('identity_conflict');

    // R7-07: Tamper ONLY report bytes on v2 official doc while keeping version & sourceVersion.
    env05.put(officialReportPath('2026-09'), {
      ...v2Doc05,
      report: gzipSync(Buffer.from(JSON.stringify({ ...v2Payload05, rows: [] }), 'utf8')).toString(
        'base64'
      ),
    });
    const indTampered07 = await readIndicatorSummary(
      env05.hospital,
      { throughMonth: '2026-09' },
      now05
    );
    expect(indTampered07.months['2026-09'].quality).not.toBe('Oficial');
    patchMonthDay(env05, '2026-10', '2026-10-01', {
      dirty: { kind: 'manual', operationId: 'op-707', at: now05.toISOString() },
    });
    await expect(readControlMonth(env05.hospital, '2026-10', now05)).rejects.toMatchObject({
      code: 'data-loss',
    });

    // R7-08a: Missing observation referenced by capture before first materialization.
    const env08 = createControllableHospital();
    seedDay(env08, '2026-10-01', 'ep-r708-orphans', 'C2', '2026-10-04T18:00:00.000Z');
    env08.del(observationPath('obs-2026-10-01'));
    expect((await readFullMonth(env08.hospital, '2026-10', now05)).readIncomplete).toBe(true);

    // R7-08b: Missing audit for discharge correction rev 1 before materialization.
    const env08b = createControllableHospital();
    seedDay(env08b, '2026-10-01', 'ep-r708-corr', 'C2', '2026-10-04T18:00:00.000Z');
    await saveTestDischargeCorrection(env08b, {
      clinicalEpisodeId: 'ep-r708-corr',
      authorityDate: '2026-10-01',
      actualDischarge: { date: '2026-10-02', time: '14:00' },
      reason: 'Corrección de prueba para verificar auditoría faltante R7-08.',
      operationId: '00000000-0000-4000-8000-000000070801',
    });
    for (const k of [...env08b.docs.keys()]) {
      if (k.includes('/cudyrDischargeAudit/')) env08b.del(k);
    }
    expect((await readFullMonth(env08b.hospital, '2026-10', now05)).readIncomplete).toBe(true);
  });

  it('replaces mutable target movements on frozen anchors in continuity & first-night (R8-01) and propagates late discharges added to initially empty conforme days (R8-02)', async () => {
    const env01 = createControllableHospital();
    const epA = 'ep-r801-cont';
    const bedEpA = buildBedOccupant(epA, { patientName: 'Paciente Concurrencia' });
    const bedPend = buildBedOccupant('ep-r801-pend', {
      bedId: 'R2',
      patientName: 'Pendiente R801',
      rut: '22.222.222-2',
      admissionDate: '2026-09-28',
    });
    putDailyRecord(env01, '2026-10-01', {
      beds: { R1: bedEpA, R2: bedPend },
      discharges: [
        buildDischarge(epA, '2026-10-01', '17:15', {
          id: 'dis-r801-01',
          patientName: 'Paciente Concurrencia',
        }),
      ],
    });
    seedDay(env01, '2026-10-03', epA, 'C2', '2026-10-05T18:00:00.000Z');
    const now01 = new Date('2026-10-06T19:00:00.000Z');
    const init01 = await readControlMonth(env01.hospital, '2026-10', now01);
    expect(init01.days['2026-10-01'].state).toBe('pending');
    expect(init01.days['2026-10-03'].state).toBe('conforme');
    expect(init01.days['2026-10-02'].eligible).toBe(0);

    setDayDischarges(env01, '2026-10-01', [], '2026-10-06T19:30:00.000Z');
    const inc01 = await readControlMonth(env01.hospital, '2026-10', now01);
    const clean01 = await readControlMonth(env01.cloneCleanSources().hospital, '2026-10', now01);
    expect(inc01.days['2026-10-02'].eligible).toBe(1);
    expect(clean01.days['2026-10-02'].eligible).toBe(1);

    // R8-01b: First-night recovery with mutable D01 discharge removed while D02 stays frozen conforme.
    const env01b = createControllableHospital();
    const epB = 'ep-r801-fn';
    await saveTestSupplement(env01b, {
      operationId: '00000000-0000-4000-8000-000000080199',
      patientName: 'Paciente R801B',
      document: '33.333.333-3',
      cells: { '2026-10-02': 'C2' },
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    const bedPendReview = { ...bedPend, admissionDate: '', admissionTime: '' };
    putDailyRecord(env01b, '2026-10-01', {
      beds: { R2: bedPendReview },
      discharges: [
        buildDischarge(epB, '2026-10-01', '17:15', {
          id: 'dis-r801b-01',
          patientName: 'Paciente R801B',
          rut: '33.333.333-3',
        }),
      ],
    });
    seedSingleBedDay(env01b, '2026-10-02', epB, {
      patientName: 'Paciente R801B',
      rut: '33.333.333-3',
      admissionDate: '2026-10-01',
    });
    seedEpisodeObsAndCapture(env01b, {
      suffix: 'r801b-02',
      censusDate: '2026-10-02',
      clinicalEpisodeId: epB,
      recordedAt: '2026-10-03T01:00:00-05:00',
      observedAt: '2026-10-04T18:00:00.000Z',
      runId: 'run-r801b',
    });
    const init01b = await readControlMonth(env01b.hospital, '2026-10', now01);
    expect(init01b.days['2026-10-01'].state).toBe('pending');
    expect(init01b.days['2026-10-02'].state).toBe('conforme');
    expect(init01b.days['2026-10-01'].eligible).toBe(0);

    setDayDischarges(env01b, '2026-10-01', [], '2026-10-06T19:30:00.000Z');
    const inc01b = await readControlMonth(env01b.hospital, '2026-10', now01);
    const clean01b = await readControlMonth(env01b.cloneCleanSources().hospital, '2026-10', now01);
    expect(inc01b.days['2026-10-01'].eligible).toBe(clean01b.days['2026-10-01'].eligible);
    expect(inc01b.days['2026-10-01'].eligible).toBe(1);

    // R8-02: Initially empty conforme D01 edited to add 17:15 discharge for D02's episode.
    const env02 = createControllableHospital();
    const ep02 = 'ep-r802-late';
    putDailyRecord(env02, '2026-08-01');
    seedSingleBedDay(env02, '2026-08-02', ep02, {
      patientName: 'Paciente R802',
      admissionDate: '2026-07-30',
    });
    const now02 = new Date('2026-08-05T19:00:00.000Z');
    const init02 = await readControlMonth(env02.hospital, '2026-08', now02);
    expect(init02.days['2026-08-01'].state).toBe('conforme');
    expect(init02.days['2026-08-02'].state).toBe('pending');

    setSingleDischarge(
      env02,
      '2026-08-01',
      ep02,
      '2026-08-01',
      '17:15',
      { id: 'dis-r802-01', patientName: 'Paciente R802' },
      '2026-08-05T19:30:00.000Z'
    );
    seedEpisodeObsAndCapture(env02, {
      suffix: 'r802-02',
      censusDate: '2026-08-02',
      clinicalEpisodeId: ep02,
      recordedAt: '2026-08-03T01:00:00-06:00',
      observedAt: '2026-08-04T18:00:00.000Z',
      runId: 'run-r802',
    });
    const inc02 = await readControlMonth(env02.hospital, '2026-08', now02);
    const clean02 = await readControlMonth(env02.cloneCleanSources().hospital, '2026-08', now02);
    expect(inc02.days['2026-08-02'].eligible).toBe(0);
    expect(inc02.days['2026-08-02'].categorized).toBe(0);
    expect(clean02.days['2026-08-02'].eligible).toBe(0);
    expect(clean02.days['2026-08-02'].categorized).toBe(0);
  });

  it('prevents order-dependent evening cell theft (R8-03), detects raw evaluationScores conflict before XLS replacement (R8-04), blocks missing-obs freeze (R8-05), verifies discharge audit chain & agreement (R8-06), checks v2 digest in recovery plan (R8-11), and validates payload shape (R8-12)', async () => {
    const nowOct = new Date('2026-10-06T19:00:00.000Z');

    // R8-03: October materialized BEFORE September with 20:15 evaluationScores + XLS C2.
    const env03 = createControllableHospital();
    const ep03 = 'ep-r803-ord';
    seedSingleBedDay(env03, '2026-09-30', ep03, {
      patientName: 'Paciente R803',
      admissionDate: '2026-09-25',
    });
    seedSingleBedDay(env03, '2026-10-01', ep03, {
      patientName: 'Paciente R803',
      admissionDate: '2026-09-25',
      evaluationScores: buildCudyrEvalScore('C2', '2026-10-01T20:15:00-05:00'),
    });
    await saveTestSupplement(env03, {
      operationId: '00000000-0000-4000-8000-000000080301',
      patientName: 'Paciente R803',
      document: '11.111.111-1',
      cells: { '2026-10-01': 'C2' },
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    expect(
      (await readControlMonth(env03.hospital, '2026-10', nowOct)).days['2026-10-01'].categorized
    ).toBe(1);
    expect(
      (await readControlMonth(env03.hospital, '2026-09', nowOct)).days['2026-09-30'].categorized
    ).toBe(0);

    // R8-04: September claims 01/10 C2 first, then Oct has 20:15 B1 + XLS C2 -> identity_conflict.
    const env04 = createControllableHospital();
    const ep04 = 'ep-r804-b1c2';
    seedSingleBedDay(env04, '2026-09-30', ep04, {
      patientName: 'Paciente R804',
      rut: '12.121.212-2',
      admissionDate: '2026-09-25',
    });
    seedSingleBedDay(
      env04,
      '2026-10-01',
      ep04,
      { patientName: 'Paciente R804', rut: '12.121.212-2', admissionDate: '2026-09-25' },
      { lastUpdated: '2026-10-01T22:00:00.000Z' }
    );
    await saveTestSupplement(env04, {
      operationId: '00000000-0000-4000-8000-000000080401',
      patientName: 'Paciente R804',
      document: '12.121.212-2',
      cells: { '2026-10-01': 'C2' },
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    const sep04 = await readControlMonth(env04.hospital, '2026-09', nowOct);
    expect(sep04.days['2026-09-30'].state).toBe('conforme');
    expect(sep04.days['2026-09-30'].categorized).toBe(1);
    seedSingleBedDay(
      env04,
      '2026-10-01',
      ep04,
      {
        patientName: 'Paciente R804',
        rut: '12.121.212-2',
        admissionDate: '2026-09-25',
        evaluationScores: buildCudyrEvalScore('B1', '2026-10-01T20:15:00-05:00'),
      },
      { lastUpdated: '2026-10-06T19:15:00.000Z' }
    );
    const oct04 = await readControlMonth(env04.hospital, '2026-10', nowOct);
    expect(oct04.days['2026-10-01'].state).toBe('pending');
    expect(oct04.days['2026-10-01'].reason).toBe('identity_conflict');

    // R8-05: Missing observation blocks conforme; restoring + onlyMutable invalidation recovers 1/1.
    const env05 = createControllableHospital();
    seedDay(env05, '2026-10-01', 'ep-r805-obs', 'C2', '2026-10-04T18:00:00.000Z');
    const obs05Path = observationPath('obs-2026-10-01');
    const savedObs05 = env05.docs.get(obs05Path)!.data;
    env05.del(obs05Path);
    expect(
      (await readControlMonth(env05.hospital, '2026-10', nowOct)).days['2026-10-01'].state
    ).not.toBe('conforme');
    env05.put(obs05Path, savedObs05);
    await markDatesDirty(env05, ['2026-10-01'], {
      kind: 'cudyr-history',
      operationId: 'op-r805-restore',
      onlyMutable: true,
    });
    const restored05 = await readFullMonth(env05.hospital, '2026-10', nowOct);
    expect(restored05.readIncomplete).toBe(false);
    expect(restored05.days['2026-10-01'].categorized).toBe(1);
    expect(restored05.evidence.observations).toHaveLength(1);

    // R8-06a: Two consecutive discharge corrections with rev-1 audit deleted before materialization.
    const env06a = createControllableHospital();
    seedDay(env06a, '2026-10-01', 'ep-r806-chain', 'C2', '2026-10-04T18:00:00.000Z');
    await saveTestDischargeCorrection(env06a, {
      clinicalEpisodeId: 'ep-r806-chain',
      authorityDate: '2026-10-01',
      actualDischarge: { date: '2026-10-02', time: '14:00' },
      reason: 'Primera corrección rev 1 para cadena R8-06.',
      operationId: '00000000-0000-4000-8000-000000080601',
    });
    await saveTestDischargeCorrection(env06a, {
      clinicalEpisodeId: 'ep-r806-chain',
      authorityDate: '2026-10-01',
      actualDischarge: { date: '2026-10-02', time: '16:00' },
      reason: 'Segunda corrección rev 2 para cadena R8-06.',
      expectedRevision: 1,
      operationId: '00000000-0000-4000-8000-000000080602',
    });
    for (const [k, v] of [...env06a.docs.entries()]) {
      if (k.includes('/cudyrDischargeAudit/') && v.data.revision === 1) env06a.del(k);
    }
    const res06a = await readFullMonth(env06a.hospital, '2026-10', nowOct);
    expect(res06a.days['2026-10-01'].state).not.toBe('conforme');
    expect(res06a.readIncomplete).toBe(true);

    // R8-06b: Correction at 14:00 whose audit declares 16:00 before materialization fails closed.
    const env06b = createControllableHospital();
    seedDay(env06b, '2026-10-01', 'ep-r806-mismatch', 'C2', '2026-10-04T18:00:00.000Z');
    await saveTestDischargeCorrection(env06b, {
      clinicalEpisodeId: 'ep-r806-mismatch',
      authorityDate: '2026-10-01',
      actualDischarge: { date: '2026-10-02', time: '14:00' },
      reason: 'Corrección 14:00 para prueba de desacuerdo R8-06.',
      operationId: '00000000-0000-4000-8000-000000080603',
    });
    tamperDoc(env06b, findDocPath(env06b, '/cudyrDischargeAudit/'), {
      actualDischarge: { date: '2026-10-02', time: '16:00', timeZone: 'Pacific/Easter' },
    });
    const res06b = await readFullMonth(env06b.hospital, '2026-10', nowOct);
    expect(res06b.days['2026-10-01'].state).not.toBe('conforme');
    expect(res06b.readIncomplete).toBe(true);

    // R8-11: Tampered Policy v2 report bytes must not be marked conforme by readRecoveryPlan.
    const env11 = createControllableHospital();
    const { payload: v2Payload11 } = await buildTestV2OfficialReport(env11, '2026-09', {
      put: false,
    });
    await buildTestV2OfficialReport(env11, '2026-09', {
      tamperedPayload: { ...v2Payload11, issues: ['tampered'] },
    });
    const plan11 = await readRecoveryPlan(env11.hospital, { month: '2026-09' }, nowOct);
    expect(plan11.days['2026-09-01'].state).toBe('unmaterialized');
    expect(plan11.days['2026-09-01'].state).not.toBe('conforme');

    // R8-12: Malformed payload.rows={} self-heals mutable and fails data-loss on conforme.
    const badShape = { rows: {}, coverage: {}, archive: {} };
    tamperDayRevisionPayload(
      env04,
      '2026-10',
      '2026-10-01',
      oct04.days['2026-10-01'].revision,
      badShape
    );
    const healed12 = await readControlMonth(env04.hospital, '2026-10', nowOct);
    expect(healed12.days['2026-10-01'].revision).toBeGreaterThan(oct04.days['2026-10-01'].revision);

    tamperDayRevisionPayload(
      env04,
      '2026-09',
      '2026-09-30',
      sep04.days['2026-09-30'].revision,
      badShape
    );
    await expect(readControlMonth(env04.hospital, '2026-09', nowOct)).rejects.toMatchObject({
      code: 'data-loss',
    });
  });

  it('closes empty-conforme TOCTOU (R9-01), blocked-bed first-night (R9-02), captureContexts continuity (R9-03), Pass-B D+1 evals (R9-04), and frozen next-month XLS claims (R9-05)', async () => {
    const nowAug = new Date('2026-09-05T19:00:00.000Z');
    const nowOct = new Date('2026-10-06T19:00:00.000Z');

    // R9-01: Empty conforme D01 edited mid-prepare via setBeforeNextTx to add 17:15 discharge.
    const env01 = createControllableHospital();
    const ep01 = 'ep-r901-toctou';
    putDailyRecord(env01, '2026-08-01');
    seedSingleBedDay(env01, '2026-08-02', ep01, {
      patientName: 'Paciente R901',
      admissionDate: '2026-07-30',
    });
    const init01 = await readControlMonth(env01.hospital, '2026-08', nowAug);
    expect(init01.days['2026-08-01'].state).toBe('conforme');
    expect(init01.days['2026-08-02'].state).toBe('pending');
    seedEpisodeObsAndCapture(env01, {
      suffix: 'r901-02',
      censusDate: '2026-08-02',
      clinicalEpisodeId: ep01,
      recordedAt: '2026-08-03T01:00:00-06:00',
      observedAt: '2026-08-04T18:00:00.000Z',
      runId: 'run-r901',
    });
    await markDatesDirty(env01, ['2026-08-02'], {
      kind: 'cudyr-history',
      operationId: 'op-r901',
      onlyMutable: true,
    });
    env01.setBeforeNextTx(async () => {
      setSingleDischarge(
        env01,
        '2026-08-01',
        ep01,
        '2026-08-01',
        '17:15',
        { id: 'dis-r901-01', patientName: 'Paciente R901' },
        '2026-09-05T19:30:00.000Z'
      );
    });
    const inc01 = await readControlMonth(env01.hospital, '2026-08', nowAug);
    const clean01 = await readControlMonth(env01.cloneCleanSources().hospital, '2026-08', nowAug);
    expect(inc01.days['2026-08-02'].eligible).toBe(0);
    expect(inc01.days['2026-08-02'].categorized).toBe(0);
    expect(clean01.days['2026-08-02'].eligible).toBe(0);

    // R9-02: First-night recovery must not turn a blocked-bed anchor into elegible.
    const env02 = createControllableHospital();
    await saveTestSupplement(env02, {
      operationId: '00000000-0000-4000-8000-000000090201',
      patientName: 'Paciente R902',
      document: '33.333.333-3',
      cells: { '2026-10-02': 'C2' },
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    putDailyRecord(env02, '2026-10-01');
    seedSingleBedDay(env02, '2026-10-02', 'ep-r902-blocked', {
      patientName: 'Paciente R902',
      rut: '33.333.333-3',
      isBlocked: true,
      admissionDate: '2026-10-01',
    });
    await readControlMonth(env02.hospital, '2026-10', nowOct);
    putDailyRecord(env02, '2026-10-01', { lastUpdated: '2026-10-06T19:20:00.000Z' });
    const inc02 = await readControlMonth(env02.hospital, '2026-10', nowOct);
    const clean02 = await readControlMonth(env02.cloneCleanSources().hospital, '2026-10', nowOct);
    expect(inc02.days['2026-10-01'].eligible).toBe(clean02.days['2026-10-01'].eligible);
    expect(inc02.days['2026-10-01'].eligible).toBe(0);
    expect(inc02.days['2026-10-01'].state).toBe('pending');

    // R9-03: Historical discharge recorded ONLY in captureContexts must not vanish on dirty D02.
    const env03 = createControllableHospital();
    const ep03 = 'ep-r903-archmove';
    seedDay(env03, '2026-08-01', ep03, 'C2', '2026-08-04T18:00:00.000Z');
    seedDay(env03, '2026-08-03', ep03, 'C2', '2026-08-05T18:00:00.000Z');
    tamperDoc(env03, capturePath('cap-2026-08-01'), {
      captureContexts: [
        {
          clinicalEpisodeId: ep03,
          patientName: 'Paciente Concurrencia',
          rut: '11.111.111-1',
          bedId: 'R1',
          bedName: 'R1',
          section: 'discharges',
          movementId: 'dis-ctx-r903',
          movementDate: '2026-08-01',
          movementTime: '17:15',
          admissionDate: '2026-08-01',
          admissionTime: '08:00',
        },
      ],
    });
    expect(
      (await readControlMonth(env03.hospital, '2026-08', nowAug)).days['2026-08-02'].eligible
    ).toBe(0);
    patchMonthDay(env03, '2026-08', '2026-08-02', {
      dirty: { kind: 'manual', operationId: 'op-r903', at: nowAug.toISOString() },
    });
    const inc03 = await readControlMonth(env03.hospital, '2026-08', nowAug);
    const clean03 = await readControlMonth(env03.cloneCleanSources().hospital, '2026-08', nowAug);
    expect(inc03.days['2026-08-02'].eligible).toBe(0);
    expect(clean03.days['2026-08-02'].eligible).toBe(0);

    // R9-04: Pass B promoting 30/09 projects timed evaluationScores.cudyr from 01/10.
    const env04 = createControllableHospital();
    const epA04 = 'ep-r904-a';
    const epB04 = 'ep-r904-b';
    await saveTestSupplement(env04, {
      operationId: '00000000-0000-4000-8000-000000090401',
      patientName: 'Paciente R904A',
      document: '11.111.111-1',
      cells: { '2026-10-01': 'C2' },
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    seedSingleBedDay(env04, '2026-09-28', 'ep-r904-c', {
      bedId: 'R2',
      patientName: 'Paciente R904C',
      rut: '33.333.333-3',
      admissionDate: '2026-09-25',
    });
    putDailyRecord(env04, '2026-09-30', {
      beds: {
        R1: buildBedOccupant(epA04, { patientName: 'Paciente R904A', admissionDate: '2026-09-25' }),
        R2: buildBedOccupant(epB04, {
          bedId: 'R2',
          patientName: 'Paciente R904B',
          rut: '22.222.222-2',
          admissionDate: '2026-09-25',
        }),
      },
    });
    seedSingleBedDay(env04, '2026-10-01', epA04, {
      patientName: 'Paciente R904A',
      admissionDate: '2026-09-25',
      evaluationScores: buildCudyrEvalScore('C2', '2026-10-01T20:15:00-05:00'),
    });
    await readControlMonth(env04.hospital, '2026-09', nowOct);
    setSingleDischarge(
      env04,
      '2026-09-28',
      epB04,
      '2026-09-28',
      '17:15',
      {
        id: 'dis-r904-b',
        bedId: 'R2',
        bedName: 'R2',
        patientName: 'Paciente R904B',
        rut: '22.222.222-2',
      },
      '2026-10-06T19:10:00.000Z'
    );
    const inc04 = await readControlMonth(env04.hospital, '2026-09', nowOct);
    const clean04 = await readControlMonth(env04.cloneCleanSources().hospital, '2026-09', nowOct);
    expect(inc04.days['2026-09-30'].categorized).toBe(0);
    expect(clean04.days['2026-09-30'].categorized).toBe(0);

    // R9-05: Frozen Oct 01 claims XLS C2; deleting live evaluationScores must not let Sep double-claim.
    const env05 = createControllableHospital();
    const ep05 = 'ep-r905-claim';
    await saveTestSupplement(env05, {
      operationId: '00000000-0000-4000-8000-000000090501',
      patientName: 'Paciente R905',
      document: '14.141.414-4',
      cells: { '2026-10-01': 'C2' },
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    seedSingleBedDay(env05, '2026-09-30', ep05, {
      patientName: 'Paciente R905',
      rut: '14.141.414-4',
      admissionDate: '2026-09-25',
    });
    seedSingleBedDay(env05, '2026-10-01', ep05, {
      patientName: 'Paciente R905',
      rut: '14.141.414-4',
      admissionDate: '2026-09-25',
      evaluationScores: buildCudyrEvalScore('C2', '2026-10-01T20:15:00-05:00'),
    });
    const oct05 = await readControlMonth(env05.hospital, '2026-10', nowOct);
    expect(oct05.days['2026-10-01'].state).toBe('conforme');
    expect(oct05.days['2026-10-01'].categorized).toBe(1);
    seedSingleBedDay(
      env05,
      '2026-10-01',
      ep05,
      { patientName: 'Paciente R905', rut: '14.141.414-4', admissionDate: '2026-09-25' },
      { lastUpdated: '2026-10-06T19:15:00.000Z' }
    );
    expect(
      (await readControlMonth(env05.hospital, '2026-09', nowOct)).days['2026-09-30'].categorized
    ).toBe(0);
  });

  it('allows legitimate cross-day 01:00 captures (R9-06), blocks missing D+1 capture obs (R9-07) & foreign-episode obs (R9-08), catches discharge rollback (R9-09), recomputes approval counts (R9-10), verifies approval audit doc (R9-14), and rejects null rows in gzip (R9-16)', async () => {
    const nowSep = new Date('2026-09-05T19:00:00.000Z');
    const nowOct = new Date('2026-10-05T19:00:00.000Z');

    // R9-06 + R9-07: Capture on 01/09 containing BOTH 01:00 (owned by 31/08) and 23:00 (owned by 01/09).
    const env06 = createControllableHospital();
    const ep06 = 'ep-r906-midnight';
    seedEpisodeAcrossDays(env06, ['2026-08-31', '2026-09-01'], ep06, {
      patientName: 'Paciente R906',
      admissionDate: '2026-08-25',
    });
    putTestObservation(env06, 'obs-r906-aug31', {
      censusDate: '2026-08-31',
      captureCensusDate: '2026-09-01',
      clinicalEpisodeId: ep06,
      sourceEvaluationId: 'src-r906-aug31',
      recordedAt: '2026-09-01T01:00:00-06:00',
      capturedAt: '2026-09-03T18:00:00.000Z',
      runId: 'run-r906',
    });
    const obsAug31Path = observationPath('obs-r906-aug31');
    const obsAug31 = env06.docs.get(obsAug31Path)!.data;
    putTestObservation(env06, 'obs-r906-sep01', {
      censusDate: '2026-09-01',
      clinicalEpisodeId: ep06,
      sourceEvaluationId: 'src-r906-sep01',
      recordedAt: '2026-09-01T23:00:00-06:00',
      capturedAt: '2026-09-03T18:00:00.000Z',
      runId: 'run-r906',
    });
    putCompleteCapture(env06, 'cap-r906-sep01', {
      censusDate: '2026-09-01',
      clinicalEpisodeId: ep06,
      observationIds: ['obs-r906-aug31', 'obs-r906-sep01'],
      observedAt: '2026-09-03T18:00:00.000Z',
      runId: 'run-r906',
      captureId: 'cg-r906-sep01',
    });
    const sep06 = await readFullMonth(env06.hospital, '2026-09', nowSep);
    expect(sep06.days['2026-09-01'].state).toBe('conforme');
    expect(sep06.days['2026-09-01'].categorized).toBe(1);
    expect(sep06.readIncomplete).toBe(false);

    env06.del(obsAug31Path);
    expect(
      (await readControlMonth(env06.hospital, '2026-08', nowSep)).days['2026-08-31'].state
    ).not.toBe('conforme');
    env06.put(obsAug31Path, obsAug31);
    await markDatesDirty(env06, ['2026-08-31'], {
      kind: 'cudyr-history',
      operationId: 'op-r907-restore',
      onlyMutable: true,
    });
    const aug07Restored = await readFullMonth(env06.hospital, '2026-08', nowSep);
    expect(aug07Restored.days['2026-08-31'].state).toBe('conforme');
    expect(aug07Restored.days['2026-08-31'].categorized).toBe(1);
    expect(aug07Restored.readIncomplete).toBe(false);

    // R9-08: Capture referencing observation of ANOTHER episode blocks conforme & full audit.
    const env08 = createControllableHospital();
    seedDay(env08, '2026-08-01', 'ep-r908-a', 'C2', '2026-08-04T18:00:00.000Z');
    seedDay(env08, '2026-08-02', 'ep-r908-b', 'C2', '2026-08-04T18:00:00.000Z');
    env08.del(observationPath('obs-2026-08-01'));
    tamperDoc(env08, capturePath('cap-2026-08-01'), { observationIds: ['obs-2026-08-02'] });
    const res08 = await readFullMonth(env08.hospital, '2026-08', nowSep);
    expect(res08.days['2026-08-01'].state).not.toBe('conforme');
    expect(res08.readIncomplete).toBe(true);

    // R9-09: Silent rollback of discharge correction from rev 2 to rev 1 while rev 2 audit exists.
    const env09 = createControllableHospital();
    seedDay(env09, '2026-08-01', 'ep-r909-rollback', 'C2', '2026-08-04T18:00:00.000Z');
    seedDay(env09, '2026-08-02', 'ep-r909-rollback', 'C2', '2026-08-04T18:00:00.000Z');
    const r909c1 = (await saveTestDischargeCorrection(env09, {
      clinicalEpisodeId: 'ep-r909-rollback',
      authorityDate: '2026-08-01',
      actualDischarge: { date: '2026-08-03', time: '14:00' },
      reason: 'Primera corrección rev 1 R9-09.',
      operationId: '00000000-0000-4000-8000-000000090901',
    })) as { correction: Record<string, unknown> };
    await saveTestDischargeCorrection(env09, {
      clinicalEpisodeId: 'ep-r909-rollback',
      authorityDate: '2026-08-01',
      actualDischarge: { date: '2026-08-01', time: '17:15' },
      reason: 'Segunda corrección rev 2 R9-09.',
      expectedRevision: 1,
      operationId: '00000000-0000-4000-8000-000000090902',
    });
    env09.put(findDocPath(env09, '/cudyrDischargeCorrections/'), r909c1.correction);
    const res09 = await readFullMonth(env09.hospital, '2026-08', nowSep);
    expect(res09.days['2026-08-02'].state).not.toBe('conforme');
    expect(res09.readIncomplete).toBe(true);

    // R9-10: Tampering index.days[date].approvable=true and categorized=8 rejected at approval.
    const env10 = createControllableHospital();
    seedObservedMonth(env10, '2026-08', 'ep-r910-idx', '2026-08-04T18:00:00.000Z', { mode: 'day' });
    env10.del(capturePath('cap-2026-08-01'));
    env10.del(observationPath('obs-2026-08-01'));
    const init10 = await readControlMonth(env10.hospital, '2026-08', nowSep);
    expect(init10.days['2026-08-01'].approvable).toBe(false);
    expect(init10.days['2026-08-02'].approvable).toBe(true);
    patchMonthDay(env10, '2026-08', '2026-08-01', { approvable: true, categorized: 8 });
    await expect(
      saveTestCensusApproval(env10, {
        month: '2026-08',
        days: extractApprovalDays(init10),
        operationId: '00000000-0000-4000-8000-000000091001',
        reason: 'Intento de aprobación con índice manipulado R9-10.',
      })
    ).rejects.toMatchObject({ code: 'data-loss' });

    // R9-14 & R9-10b: Tampered categorized=8 fails data-loss; deleted approval audit removes Oficial.
    const env14 = createControllableHospital();
    seedObservedMonth(env14, '2026-09', 'ep-r914-audit', '2026-09-04T18:00:00.000Z', {
      mode: 'day',
    });
    const init14 = await readControlMonth(env14.hospital, '2026-09', nowOct);
    const approvalDays14 = extractApprovalDays(init14);
    const idx14Orig = structuredClone(getMonthIndex(env14, '2026-09'));
    patchMonthDay(env14, '2026-09', '2026-09-01', { categorized: 8 });
    await expect(
      saveTestCensusApproval(env14, {
        month: '2026-09',
        days: approvalDays14,
        operationId: '00000000-0000-4000-8000-000000091002',
        reason: 'Intento de aprobación con conteo inflado R9-10.',
      })
    ).rejects.toMatchObject({ code: 'data-loss' });
    env14.put(monthIndexPath('2026-09'), idx14Orig);
    await saveTestCensusApproval(env14, {
      month: '2026-09',
      days: approvalDays14,
      operationId: '00000000-0000-4000-8000-000000091401',
      reason: 'Cierre oficial válido para prueba R9-14.',
    });
    const revAuditKey14 = findDocPath(env14, '/cudyrVerifiedContexts/2026-09/revisions/');
    expect(revAuditKey14).toBeTruthy();
    env14.del(revAuditKey14);
    expect((await readFullMonth(env14.hospital, '2026-09', nowOct)).readIncomplete).toBe(true);
    expect(
      (await readIndicatorSummary(env14.hospital, { throughMonth: '2026-09' }, nowOct)).months[
        '2026-09'
      ].quality
    ).not.toBe('Oficial');

    // R9-16: [null] inside payload.rows self-heals mutable and fails data-loss on conforme.
    const nullRows = { rows: [null], coverage: {}, archive: {} };
    tamperDayRevisionPayload(
      env10,
      '2026-08',
      '2026-08-01',
      init10.days['2026-08-01'].revision,
      nullRows
    );
    const healed16 = await readControlMonth(env10.hospital, '2026-08', nowSep);
    expect(healed16.days['2026-08-01'].revision).toBeGreaterThan(
      init10.days['2026-08-01'].revision
    );

    tamperDayRevisionPayload(
      env14,
      '2026-09',
      '2026-09-01',
      init14.days['2026-09-01'].revision,
      nullRows
    );
    await expect(readControlMonth(env14.hospital, '2026-09', nowOct)).rejects.toMatchObject({
      code: 'data-loss',
    });
  });

  it('guards all window dates in tx (R10-01), falls through stale v2 to v3 (R10-02), blocks reviewed_documentary double claim (R10-03), loads monthTo+1 live (R10-04), and projects nextDayObs captureContexts movements (R10-05)', async () => {
    const nowAug = new Date('2026-09-05T19:00:00.000Z');
    const nowOct = new Date('2026-10-06T19:00:00.000Z');

    // R10-01: Pending D01 gains 17:15 discharge for D02's episode via setBeforeNextTx.
    const env01 = createControllableHospital();
    const epA01 = 'ep-r1001-a';
    seedSingleBedDay(env01, '2026-08-01', 'ep-r1001-b', {
      bedId: 'R2',
      patientName: 'Paciente R1001B',
      rut: '22.222.222-2',
      admissionDate: '2026-07-30',
    });
    seedSingleBedDay(env01, '2026-08-02', epA01, {
      patientName: 'Paciente R1001A',
      admissionDate: '2026-07-30',
    });
    await readControlMonth(env01.hospital, '2026-08', nowAug);
    seedEpisodeObsAndCapture(env01, {
      suffix: 'r1001-02',
      censusDate: '2026-08-02',
      clinicalEpisodeId: epA01,
      recordedAt: '2026-08-03T01:00:00-06:00',
      observedAt: '2026-08-04T18:00:00.000Z',
      runId: 'run-r1001',
    });
    await markDatesDirty(env01, ['2026-08-02'], {
      kind: 'cudyr-history',
      operationId: 'op-r1001',
      onlyMutable: true,
    });
    env01.setBeforeNextTx(async () => {
      setSingleDischarge(
        env01,
        '2026-08-01',
        epA01,
        '2026-08-01',
        '17:15',
        { id: 'dis-r1001-a', patientName: 'Paciente R1001A' },
        '2026-09-05T19:30:00.000Z'
      );
    });
    const inc01 = await readControlMonth(env01.hospital, '2026-08', nowAug);
    const clean01 = await readControlMonth(env01.cloneCleanSources().hospital, '2026-08', nowAug);
    expect(inc01.days['2026-08-02'].eligible).toBe(0);
    expect(clean01.days['2026-08-02'].eligible).toBe(0);

    // R10-02 + R10-03: Frozen Oct 01 v3 + expired stale v2 doc + reviewed_documentary_context on Sep 30.
    const env02 = createControllableHospital();
    const ep02 = 'ep-r1002-xls';
    const savedSup02 = await saveTestSupplement(env02, {
      operationId: '00000000-0000-4000-8000-000000100201',
      patientName: 'Paciente R1002',
      document: '15.151.515-5',
      cells: { '2026-10-01': 'C2' },
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    seedSingleBedDay(env02, '2026-09-30', ep02, {
      patientName: 'Paciente R1002',
      rut: '15.151.515-5',
      admissionDate: '2026-09-25',
    });
    seedSingleBedDay(env02, '2026-10-01', ep02, {
      patientName: 'Paciente R1002',
      rut: '15.151.515-5',
      admissionDate: '2026-09-25',
      evaluationScores: buildCudyrEvalScore('C2', '2026-10-01T20:15:00-05:00'),
    });
    await readControlMonth(env02.hospital, '2026-10', nowOct);
    seedSingleBedDay(
      env02,
      '2026-10-01',
      ep02,
      { patientName: 'Paciente R1002', rut: '15.151.515-5', admissionDate: '2026-09-25' },
      { lastUpdated: '2026-10-06T19:10:00.000Z' }
    );
    await buildTestV2OfficialReport(env02, '2026-10', {
      sourceVersionOverride: 'expired-source-version',
      versionOverride: 'stale-v2-ver',
      tamperedPayload: { rows: [] },
    });
    expect(
      (await readControlMonth(env02.hospital, '2026-09', nowOct)).days['2026-09-30'].categorized
    ).toBe(0);

    putTestVerifiedContext(env02, '2026-09', {
      updatedAt: '2026-10-06T19:20:00.000Z',
      entries: [
        buildVerifiedContextEntry('2026-09-30', ep02, savedSup02.id, {
          id: 'rev-r1003',
          document: '15.151.515-5',
          patientName: 'Paciente R1002',
          group: 'media',
          reason: 'Intento de doble adjudicación R10-03',
        }),
      ],
    });
    await markDatesDirty(env02, ['2026-09-30'], {
      kind: 'verified-context',
      operationId: 'op-r1003',
      onlyMutable: false,
    });
    const sep03 = await readControlMonth(env02.hospital, '2026-09', nowOct);
    expect(sep03.days['2026-09-30'].state).toBe('pending');
    expect(sep03.days['2026-09-30'].categorized).toBe(0);

    // R10-04: Touching ONLY lastUpdated of 30/08 preserves cross-month 01/09 discharge dated 31/08 00:30.
    const env04 = createControllableHospital();
    const epA04 = 'ep-r1004-a';
    const beds30 = {
      R1: buildBedOccupant(epA04, { patientName: 'Paciente R1004A', admissionDate: '2026-08-25' }),
      R2: buildBedOccupant('ep-r1004-b', {
        bedId: 'R2',
        patientName: 'Paciente R1004B',
        rut: '22.222.222-2',
        admissionDate: '2026-08-25',
      }),
    };
    putDailyRecord(env04, '2026-08-30', { beds: beds30 });
    putDailyRecord(env04, '2026-08-31', { beds: { R1: beds30.R1 } });
    setSingleDischarge(env04, '2026-09-01', epA04, '2026-08-31', '00:30', {
      id: 'dis-r1004-sep01',
      patientName: 'Paciente R1004A',
    });
    const init04 = await readControlMonth(env04.hospital, '2026-08', nowAug);
    expect(init04.days['2026-08-30'].eligible).toBe(1);
    expect(init04.days['2026-08-31'].state).toBe('conforme');
    putDailyRecord(env04, '2026-08-30', {
      lastUpdated: '2026-09-05T19:15:00.000Z',
      beds: beds30,
    });
    const inc04 = await readControlMonth(env04.hospital, '2026-08', nowAug);
    const clean04 = await readControlMonth(env04.cloneCleanSources().hospital, '2026-08', nowAug);
    expect(inc04.days['2026-08-30'].eligible).toBe(1);
    expect(clean04.days['2026-08-30'].eligible).toBe(1);

    // R10-05: Discharge 01/09 00:30 recorded ONLY in obs-sep01.captureContexts excludes 31/08.
    const env05 = createControllableHospital();
    const ep05 = 'ep-r1005-obsctx';
    seedSingleBedDay(env05, '2026-08-31', ep05, {
      patientName: 'Paciente R1005',
      rut: '16.161.616-6',
      admissionDate: '2026-08-25',
    });
    putTestObservation(env05, 'obs-r1005-sep01', {
      censusDate: '2026-09-01',
      clinicalEpisodeId: ep05,
      sourceEvaluationId: 'src-r1005-sep01',
      recordedAt: '2026-09-01T23:00:00-06:00',
      capturedAt: '2026-09-03T18:00:00.000Z',
      runId: 'run-r1005',
      captureContexts: [
        {
          clinicalEpisodeId: ep05,
          patientName: 'Paciente R1005',
          rut: '16.161.616-6',
          bedId: 'R1',
          bedName: 'R1',
          section: 'discharges',
          movementId: 'dis-r1005-obs',
          movementDate: '2026-09-01',
          movementTime: '00:30',
          admissionDate: '2026-08-25',
          admissionTime: '08:00',
        },
      ],
    });
    expect(
      (await readControlMonth(env05.hospital, '2026-08', nowAug)).days['2026-08-31'].eligible
    ).toBe(0);
  });

  it('keeps D01 conforme when D02 adds 01:00 obs (R10-06), validates D+2 captures (R10-07), catches deleted correction & duplicate audit rev (R10-08), enforces date binding (R10-09), validates approval audit payload (R10-10), and detects/repairs dirty corrupt gzip on Read 1 (R10-16)', async () => {
    const nowSep = new Date('2026-09-05T19:00:00.000Z');
    const nowOct = new Date('2026-10-05T19:00:00.000Z');

    // R10-06: D01 conforme, D02 pending -> D02 gains capture with BOTH 01:00 (for D01) & 23:15 (for D02).
    const env06 = createControllableHospital();
    const ep06 = 'ep-r1006-d02cap';
    seedDay(env06, '2026-08-01', ep06, 'C2', '2026-08-03T18:00:00.000Z');
    seedSingleBedDay(env06, '2026-08-02', ep06, { patientName: 'Paciente Concurrencia' });
    seedEmptyMonthDays(env06, '2026-08', { from: 3 });
    const init06 = await readControlMonth(env06.hospital, '2026-08', nowSep);
    expect(init06.days['2026-08-01'].state).toBe('conforme');
    expect(init06.days['2026-08-02'].state).toBe('pending');
    putTestObservation(env06, 'obs-r1006-0100', {
      censusDate: '2026-08-01',
      captureCensusDate: '2026-08-02',
      clinicalEpisodeId: ep06,
      sourceEvaluationId: 'src-r1006-0100',
      recordedAt: '2026-08-02T01:00:00-06:00',
      capturedAt: '2026-08-04T18:00:00.000Z',
      runId: 'run-r1006',
    });
    putTestObservation(env06, 'obs-r1006-2315', {
      censusDate: '2026-08-02',
      clinicalEpisodeId: ep06,
      sourceEvaluationId: 'src-r1006-2315',
      recordedAt: '2026-08-02T23:15:00-06:00',
      capturedAt: '2026-08-04T18:00:00.000Z',
      runId: 'run-r1006',
    });
    putCompleteCapture(env06, 'cap-r1006-02', {
      censusDate: '2026-08-02',
      clinicalEpisodeId: ep06,
      observationIds: ['obs-r1006-0100', 'obs-r1006-2315'],
      observedAt: '2026-08-04T18:00:00.000Z',
      runId: 'run-r1006',
      captureId: 'cg-r1006-02',
    });
    await markDatesDirty(env06, ['2026-08-01', '2026-08-02'], {
      kind: 'cudyr-history',
      operationId: 'op-r1006',
      onlyMutable: true,
    });
    const full06 = await readFullMonth(env06.hospital, '2026-08', nowSep);
    expect(full06.days['2026-08-01'].state).toBe('conforme');
    expect(full06.days['2026-08-02'].state).toBe('conforme');
    expect(full06.readIncomplete).toBe(false);

    // R10-07: Only capture for 31/08 is a D+2 (02/09) capture with one missing obs.
    const env07 = createControllableHospital();
    const ep07 = 'ep-r1007-dplus2';
    seedSingleBedDay(env07, '2026-08-31', ep07, {
      patientName: 'Paciente R1007',
      admissionDate: '2026-08-25',
    });
    putTestObservation(env07, 'obs-r1007-valid', {
      censusDate: '2026-08-31',
      captureCensusDate: '2026-09-02',
      clinicalEpisodeId: ep07,
      sourceEvaluationId: 'src-r1007',
      recordedAt: '2026-08-31T23:15:00-06:00',
      capturedAt: '2026-09-03T18:00:00.000Z',
      runId: 'run-r1007',
    });
    putCompleteCapture(env07, 'cap-r1007-d2', {
      censusDate: '2026-09-02',
      clinicalEpisodeId: ep07,
      observationIds: ['obs-r1007-valid', 'obs-r1007-missing'],
      observedAt: '2026-09-03T18:00:00.000Z',
      runId: 'run-r1007',
      captureId: 'cg-r1007-d2',
    });
    expect(
      (await readControlMonth(env07.hospital, '2026-08', nowSep)).days['2026-08-31'].state
    ).not.toBe('conforme');

    // R10-08a & R10-08b: Deleted correction doc & contradictory duplicate rev-1 audit.
    const env08 = createControllableHospital();
    seedDay(env08, '2026-08-01', 'ep-r1008-delcorr', 'C2', '2026-08-04T18:00:00.000Z');
    seedDay(env08, '2026-08-02', 'ep-r1008-delcorr', 'C2', '2026-08-04T18:00:00.000Z');
    await saveTestDischargeCorrection(env08, {
      clinicalEpisodeId: 'ep-r1008-delcorr',
      authorityDate: '2026-08-01',
      actualDischarge: { date: '2026-08-01', time: '17:15' },
      reason: 'Corrección rev 1 para prueba R10-08.',
      operationId: '00000000-0000-4000-8000-000000100801',
    });
    const corrKey08 = findDocPath(env08, '/cudyrDischargeCorrections/');
    const savedCorr08 = env08.docs.get(corrKey08)!.data;
    env08.del(corrKey08);
    const res08a = await readFullMonth(env08.hospital, '2026-08', nowSep);
    expect(res08a.days['2026-08-02'].state).not.toBe('conforme');
    expect(res08a.readIncomplete).toBe(true);

    env08.put(corrKey08, savedCorr08);
    const origAuditKey08 = findDocPath(env08, '/cudyrDischargeAudit/');
    const origAudit08 = env08.docs.get(origAuditKey08)!.data;
    env08.put(`${origAuditKey08}-dup`, {
      ...origAudit08,
      id: `${String(origAudit08.id)}-dup`,
      actualDischarge: { date: '2026-08-03', time: '14:00', timeZone: 'Pacific/Easter' },
    });
    const res08b = await readFullMonth(env08.hospital, '2026-08', nowSep);
    expect(res08b.days['2026-08-02'].state).not.toBe('conforme');
    expect(res08b.readIncomplete).toBe(true);

    // R10-09 & R10-10: Approval audit tamper, stripped approvalId, and cross-day revision copy.
    const env09 = createControllableHospital();
    seedObservedMonth(env09, '2026-09', 'ep-r1009-copy', '2026-09-04T18:00:00.000Z', {
      mode: 'day',
    });
    const init09 = await readControlMonth(env09.hospital, '2026-09', nowOct);
    await saveTestCensusApproval(env09, {
      month: '2026-09',
      days: extractApprovalDays(init09),
      operationId: '00000000-0000-4000-8000-000000101001',
      reason: 'Cierre válido para pruebas R10-09/10/16.',
    });
    const revAuditKey10 = findDocPath(env09, '/cudyrVerifiedContexts/2026-09/revisions/');
    const savedAudit10 = env09.docs.get(revAuditKey10)!.data;
    env09.put(revAuditKey10, {});
    expect((await readFullMonth(env09.hospital, '2026-09', nowOct)).readIncomplete).toBe(true);
    expect(
      (await readIndicatorSummary(env09.hospital, { throughMonth: '2026-09' }, nowOct)).months[
        '2026-09'
      ].quality
    ).not.toBe('Oficial');

    env09.del(revAuditKey10);
    const savedIdx09 = structuredClone(getMonthIndex(env09, '2026-09'));
    patchMonthIndex(env09, '2026-09', idx => {
      delete idx.official?.approvalId;
    });
    expect((await readFullMonth(env09.hospital, '2026-09', nowOct)).readIncomplete).toBe(true);
    expect(
      (await readIndicatorSummary(env09.hospital, { throughMonth: '2026-09' }, nowOct)).months[
        '2026-09'
      ].quality
    ).not.toBe('Oficial');
    env09.put(revAuditKey10, savedAudit10);
    env09.put(monthIndexPath('2026-09'), savedIdx09);

    const env09Copy = env09.cloneCleanSources();
    const init09c = await readControlMonth(env09Copy.hospital, '2026-09', nowOct);
    const rev1 = init09c.days['2026-09-01'].revision;
    env09Copy.put(
      dayRevisionPath('2026-09', '2026-09-02', rev1),
      env09Copy.docs.get(dayRevisionPath('2026-09', '2026-09-01', rev1))!.data
    );
    patchMonthIndex(env09Copy, '2026-09', idx => {
      idx.days['2026-09-02'] = structuredClone(idx.days['2026-09-01']);
    });
    await expect(readFullMonth(env09Copy.hospital, '2026-09', nowOct)).rejects.toMatchObject({
      code: 'data-loss',
    });

    // R10-16a & R10-16b: Corrupt rows:[null] on dirty conforme (data-loss) & mutable (repairs on Read 1).
    const nullRows = { rows: [null], coverage: {}, archive: {} };
    const env16c = createControllableHospital();
    seedDay(env16c, '2026-09-01', 'ep-r1016-c', 'C2', '2026-09-04T18:00:00.000Z');
    const init16c = await readControlMonth(env16c.hospital, '2026-09', nowOct);
    expect(init16c.days['2026-09-01'].state).toBe('conforme');
    tamperDayRevisionPayload(
      env16c,
      '2026-09',
      '2026-09-01',
      init16c.days['2026-09-01'].revision,
      nullRows
    );
    await markDatesDirty(env16c, ['2026-09-01'], {
      kind: 'manual',
      operationId: 'op-r1016-conf',
      onlyMutable: false,
    });
    await expect(readFullMonth(env16c.hospital, '2026-09', nowOct)).rejects.toMatchObject({
      code: 'data-loss',
    });

    const env16m = createControllableHospital();
    seedSingleBedDay(env16m, '2026-08-01', 'ep-r1016-m', {
      patientName: 'Paciente R1016M',
      admissionDate: '2026-07-30',
    });
    const init16m = await readControlMonth(env16m.hospital, '2026-08', nowSep);
    expect(init16m.days['2026-08-01'].state).toBe('pending');
    tamperDayRevisionPayload(
      env16m,
      '2026-08',
      '2026-08-01',
      init16m.days['2026-08-01'].revision,
      nullRows
    );
    await markDatesDirty(env16m, ['2026-08-01'], {
      kind: 'manual',
      operationId: 'op-r1016-mut',
      onlyMutable: false,
    });
    const firstRead16m = await readFullMonth(env16m.hospital, '2026-08', nowSep);
    expect(firstRead16m.days['2026-08-01'].revision).toBeGreaterThan(
      init16m.days['2026-08-01'].revision
    );
    expect(firstRead16m.readIncomplete).toBe(false);
  });

  describe('Round 11 server & engine invariants', () => {
    const nowOct = new Date('2026-10-05T18:00:00.000Z');
    const nowSep = new Date('2026-09-05T18:00:00.000Z');
    const nowNov = new Date('2026-11-05T18:00:00.000Z');

    it('blocks intra-month documentary link to D+1 XLS cell when D+1 has a timed 20:15 evening score (R11-01)', async () => {
      const env = createControllableHospital();
      const supp = await saveTestSupplement(env, {
        operationId: '00000000-0000-4000-8000-000000110101',
        patientName: 'Paciente R1101',
        document: '11.111.111-1',
        cells: { '2026-10-02': 'C2' },
        importedAt: '2026-10-05T18:00:00.000Z',
        actor: ADMIN_ACTOR,
      });
      const ev = putTestContextEvidence(env, 'ev-r1101');
      seedObservedBedDay(env, '2026-10-02', 'ep-r1101', 'C2', '2026-10-04T18:00:00.000Z', {
        recordedAt: '2026-10-02T20:15:00-05:00',
      });
      expect(
        (await readControlMonth(env.hospital, '2026-10', nowNov)).days['2026-10-02'].state
      ).toBe('conforme');

      putTestVerifiedContext(env, '2026-10', {
        reviewedBy: ADMIN_ACTOR,
        updatedAt: '2026-10-06T19:20:00.000Z',
        entries: [
          buildVerifiedContextEntry('2026-10-01', 'ep-r1101', supp.id, {
            evidenceHashes: [ev.sha256],
            reason: 'Prueba intra-mes R11-01.',
          }),
        ],
        reconstructedDays: [
          { date: '2026-10-01', reason: 'Reconstruido R11-01', evidenceHashes: [ev.sha256] },
        ],
      });
      await markDatesDirty(env, ['2026-10-01'], {
        kind: 'verified-context',
        operationId: 'op-r1101',
        onlyMutable: false,
      });
      for (const h of [env.hospital, env.cloneCleanSources().hospital]) {
        const res = await readControlMonth(h, '2026-10', nowNov);
        expect(res.days['2026-10-01'].state).not.toBe('conforme');
        expect(res.days['2026-10-01'].approvable).toBe(false);
        expect(res.days['2026-10-01'].categorized).toBe(0);
      }
    });

    it('invalidates mutable prior-month day and aborts stale approval when next-month effective discharge is removed (R11-02)', async () => {
      const env = createControllableHospital();
      seedEmptyMonthDays(env, '2026-08', { skip: [30] });
      seedSingleBedDay(env, '2026-08-30', 'ep-r1102', {
        patientName: 'Paciente R1102',
        admissionDate: '2026-08-25',
      });
      putTestVerifiedContext(env, '2026-08', {
        revision: 0,
        reconstructedDays: [
          { date: '2026-08-30', reason: 'Reconstruido R11-02', evidenceHashes: [] },
        ],
      });
      setSingleDischarge(env, '2026-09-01', 'ep-r1102', '2026-08-31', '00:30', {
        id: 'dis-r1102',
        patientName: 'Paciente R1102',
      });
      const init = await readControlMonth(env.hospital, '2026-08', nowSep);
      expect(init.days['2026-08-30'].eligible).toBe(0);
      expect(init.days['2026-08-30'].approvable).toBe(true);

      putDailyRecord(env, '2026-09-01', { lastUpdated: '2026-09-02T10:00:00.000Z' });
      await expect(
        saveTestCensusApproval(env, {
          month: '2026-08',
          days: extractApprovalDays(init),
          operationId: '00000000-0000-4000-8000-000000110201',
          reason: 'Aprobación obsoleta tras retiro de egreso en 01/09.',
        })
      ).rejects.toMatchObject({ code: 'aborted' });
      const after = await readControlMonth(env.hospital, '2026-08', nowSep);
      expect(after.days['2026-08-30'].eligible).toBe(1);
      expect(after.days['2026-08-30'].approvable).toBe(false);
    });

    it('fails detail=full and census approval when a cross-month discharge observation is deleted (R11-03)', async () => {
      const env = createControllableHospital();
      seedEmptyMonthDays(env, '2026-08', { skip: [30] });
      seedSingleBedDay(env, '2026-08-30', 'ep-r1103', {
        patientName: 'Paciente R1103',
        admissionDate: '2026-08-25',
      });
      putTestObservation(env, 'obs-r1103-0901', {
        censusDate: '2026-09-01',
        clinicalEpisodeId: 'ep-r1103',
        source: 'Eloísa · Gestión de Camas',
        recordedAt: '2026-09-01T21:00:00-05:00',
        isDeleted: false,
        minimal: true,
        captureContexts: [
          {
            clinicalEpisodeId: 'ep-r1103',
            rut: '11.111.111-1',
            patientName: 'Paciente R1103',
            section: 'discharges',
            bedId: 'R1',
            movementId: 'mov-r1103',
            movementDate: '2026-08-31',
            movementTime: '00:30',
          },
        ],
      });
      const init = await readControlMonth(env.hospital, '2026-08', nowSep);
      expect(init.days['2026-08-30'].eligible).toBe(0);
      expect(init.days['2026-08-30'].state).toBe('conforme');

      env.del(observationPath('obs-r1103-0901'));
      expect((await readFullMonth(env.hospital, '2026-08', nowSep)).readIncomplete).toBe(true);
      await expect(
        saveTestCensusApproval(env, {
          month: '2026-08',
          days: extractApprovalDays(init),
          operationId: '00000000-0000-4000-8000-000000110301',
          reason: 'Intento de cierre tras borrado de observación 01/09.',
        })
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('blocks conforme and approval on blank capture observationId or prior-date capture with missing observation (R11-04, R11-13)', async () => {
      for (const { epId, capId, censusDate, secondObs } of [
        { epId: 'ep-r1104', capId: 'cap-r1104-blank', censusDate: '2026-09-02', secondObs: '' },
        {
          epId: 'ep-r1113',
          capId: 'cap-r1113-earlier',
          censusDate: '2026-08-30',
          secondObs: 'obs-r1113-missing',
        },
      ]) {
        const env = createControllableHospital();
        seedObservedBedDay(env, '2026-08-31', epId, 'C2', '2026-09-02T18:00:00.000Z');
        env.del(capturePath(`cap-${epId}-2026-08-31`));
        putCompleteCapture(env, capId, {
          censusDate,
          clinicalEpisodeId: epId,
          observedAt: '2026-09-02T18:00:00.000Z',
          observationIds: [`obs-${epId}-2026-08-31`, secondObs],
          captureId: `run-${capId}`,
          minimal: true,
        });
        const res = await readControlMonth(env.hospital, '2026-08', nowSep);
        expect(res.days['2026-08-31'].state).not.toBe('conforme');
        expect(res.days['2026-08-31'].approvable).toBe(false);
      }
    });

    it('enforces discharge audit integrity across post-mat contradictions, duplicate docIds, and marker drift (R11-05, R11-06, R11-14)', async () => {
      const env05 = createControllableHospital();
      seedObservedMonth(env05, '2026-09', 'ep-r1105', '2026-09-04T18:00:00.000Z');
      await saveTestDischargeCorrection(env05, {
        clinicalEpisodeId: 'ep-r1105',
        authorityDate: '2026-09-01',
        actualDischarge: { date: '2026-09-02', time: '14:00' },
        reason: 'Alta real verificada para R11-05/06/14.',
        operationId: '00000000-0000-4000-8000-000000110501',
      });
      const init05 = await readControlMonth(env05.hospital, '2026-09', nowOct);
      expect(init05.days['2026-09-01'].state).toBe('conforme');
      const origAudit05 = env05.docs.get(findDocPath(env05, '/cudyrDischargeAudit/'))!.data;

      // R11-05: Insert contradictory rev-1 audit AFTER materialization.
      env05.put(`${HOSPITAL_PATH}/cudyrDischargeAudit/contradictory-rev1`, {
        ...origAudit05,
        id: 'contradictory-rev1',
        operationId: '00000000-0000-4000-8000-000000110599',
        actualDischarge: { date: '2026-09-01', time: '00:10', timeZone: 'Pacific/Easter' },
      });
      expect((await readFullMonth(env05.hospital, '2026-09', nowOct)).readIncomplete).toBe(true);
      await expect(
        saveTestCensusApproval(env05, {
          month: '2026-09',
          days: extractApprovalDays(init05),
          operationId: '00000000-0000-4000-8000-000000110502',
          reason: 'Intento de cierre con auditoría contradictoria R11-05.',
        })
      ).rejects.toMatchObject({ code: 'data-loss' });
      env05.del(`${HOSPITAL_PATH}/cudyrDischargeAudit/contradictory-rev1`);

      // R11-06: Duplicate doc keeping SAME internal id before materialization.
      const env06 = env05.cloneCleanSources();
      env06.put(`${HOSPITAL_PATH}/cudyrDischargeAudit/0000-duplicate`, {
        ...origAudit05,
        actualDischarge: { date: '2026-09-01', time: '00:10', timeZone: 'Pacific/Easter' },
      });
      const ctrl06 = await readControlMonth(env06.hospital, '2026-09', nowOct);
      expect(ctrl06.days['2026-09-01'].state).not.toBe('conforme');
      expect(ctrl06.days['2026-09-01'].approvable).toBe(false);

      // R11-14: Changing ONLY discharge marker operation to 'other-op' blocks control too.
      const env14 = env05.cloneCleanSources();
      tamperDoc(env14, findDocPath(env14, '/cudyrArchiveVersions/discharge-'), {
        operation: 'other-op',
      });
      const ctrl14 = await readControlMonth(env14.hospital, '2026-09', nowOct);
      expect(ctrl14.days['2026-09-01'].state).not.toBe('conforme');
      expect(ctrl14.days['2026-09-01'].approvable).toBe(false);
    });

    it('fails closed on deleted official.version, swapped day revision, or tampered index counts after approval (R11-07, R11-08)', async () => {
      const env = createControllableHospital();
      seedObservedMonth(env, '2026-09', 'ep-r1107', '2026-09-04T18:00:00.000Z');
      const init = await readControlMonth(env.hospital, '2026-09', nowOct);
      await saveTestCensusApproval(env, {
        month: '2026-09',
        days: extractApprovalDays(init),
        operationId: '00000000-0000-4000-8000-000000110701',
        reason: 'Cierre oficial válido para R11-07 y R11-08.',
      });
      const savedIdx = structuredClone(getMonthIndex(env, '2026-09'));
      const revAuditKey = findDocPath(env, '/cudyrVerifiedContexts/2026-09/revisions/');
      const savedAudit = env.docs.get(revAuditKey)!.data;

      // R11-07: Delete official.version + replace audit doc with {}.
      patchMonthIndex(env, '2026-09', idx => {
        delete idx.official?.version;
      });
      env.put(revAuditKey, {});
      const full07 = await readFullMonth(env.hospital, '2026-09', nowOct);
      expect(full07.readIncomplete).toBe(true);
      expect(full07.official).toBeUndefined();
      expect(
        (await readIndicatorSummary(env.hospital, { throughMonth: '2026-09' }, nowOct)).months[
          '2026-09'
        ].quality
      ).not.toBe('Oficial');
      env.put(revAuditKey, savedAudit);
      env.put(monthIndexPath('2026-09'), savedIdx);

      // R11-08a: Swap 01/09 index + revision for a DIFFERENT valid empty-day pair for 01/09.
      const altPayload = {
        rows: [],
        coverage: { date: '2026-09-01', state: 'disponible', lastSyncedAt: '', runId: '' },
        archive: { date: '2026-09-01', state: 'complete', reason: 'OK' },
        issues: [],
        exclusions: [],
        evidence: {
          observations: [],
          captureIds: [],
          captureDigests: [],
          correctionAuditIds: [],
          supplementIds: [],
        },
        context: { neonatalContexts: {} },
      };
      const altFp = await engine.cudyrDayV3Fingerprint({ date: '2026-09-01', ...altPayload });
      const altDigest = await engine.cudyrDayClientContentDigest({
        date: '2026-09-01',
        ...altPayload,
      });
      env.put(dayRevisionPath('2026-09', '2026-09-01', 9), {
        schemaVersion: 1,
        policyVersion: 3,
        month: '2026-09',
        date: '2026-09-01',
        revision: 9,
        fingerprint: altFp,
        materializedAt: nowOct.toISOString(),
        encoding: 'gzip-json',
        payload: gzipSync(Buffer.from(JSON.stringify(altPayload), 'utf8')),
      });
      patchMonthDay(env, '2026-09', '2026-09-01', d => {
        Object.assign(d, {
          revision: 9,
          fingerprint: altFp,
          contentDigest: altDigest,
          eligible: 0,
          categorized: 0,
        });
        d.summaryDigest = daySummaryDigest('2026-09', '2026-09-01', d);
      });
      const full08a = await readFullMonth(env.hospital, '2026-09', nowOct);
      expect(full08a.readIncomplete).toBe(true);
      expect(full08a.official).toBeUndefined();
      expect(
        (await readIndicatorSummary(env.hospital, { throughMonth: '2026-09' }, nowOct)).months[
          '2026-09'
        ].quality
      ).not.toBe('Oficial');

      // R11-08b: Restore real revision & tamper counts (8/7) even with recomputed summaryDigest.
      env.put(monthIndexPath('2026-09'), savedIdx);
      patchMonthDay(env, '2026-09', '2026-09-01', d => {
        d.eligible = 8;
        d.categorized = 7;
        d.summaryDigest = daySummaryDigest('2026-09', '2026-09-01', d);
      });
      const ind08b = await readIndicatorSummary(env.hospital, { throughMonth: '2026-09' }, nowOct);
      expect(ind08b.months['2026-09'].quality).not.toBe('Oficial');
      expect(ind08b.months['2026-09'].categorized).not.toBe(7);
      await expect(readFullMonth(env.hospital, '2026-09', nowOct)).rejects.toMatchObject({
        code: 'data-loss',
      });
    });

    it('hydrates allCaptureObsById for Pass B newly discovered episodes without false missing-observation issues (R11-12)', async () => {
      const env = createControllableHospital();
      const epShared = 'ep-r1112-shared';
      const epNew = 'ep-r1112-new';
      seedSingleBedDay(env, '2026-08-29', 'ep-r1112-other', {
        bedId: 'R2',
        patientName: 'Otro 29',
        rut: '99.999.999-9',
        admissionDate: '2026-08-25',
      });
      seedSingleBedDay(env, '2026-08-30', epShared, {
        patientName: 'Shared 12',
        rut: '22.222.222-2',
        admissionDate: '2026-08-25',
      });
      putTestObservation(env, 'obs-r1112-0902', {
        censusDate: '2026-09-02',
        clinicalEpisodeId: epNew,
        source: 'Eloísa · Gestión de Camas',
        recordedAt: '2026-08-30T22:00:00-05:00',
        isDeleted: false,
        minimal: true,
        captureContexts: [
          {
            clinicalEpisodeId: epNew,
            rut: '77.777.777-7',
            patientName: 'Nuevo 12',
            section: 'census',
            bedId: 'R4',
            bedName: 'R4',
          },
        ],
      });
      putCompleteCapture(env, 'cap-r1112-0902', {
        censusDate: '2026-09-02',
        clinicalEpisodeId: epNew,
        observedAt: '2026-09-02T18:00:00.000Z',
        observationIds: ['obs-r1112-0902'],
        captureId: 'run-r1112-0902',
        minimal: true,
      });
      await readControlMonth(env.hospital, '2026-08', nowSep);

      setSingleDischarge(
        env,
        '2026-08-29',
        epShared,
        '2026-08-29',
        '14:00',
        { id: 'dis-r1112-29', patientName: 'Shared 12', rut: '22.222.222-2' },
        '2026-09-02T20:00:00.000Z'
      );
      onDailyRecordFullRead(env, '2026-08-30', count => {
        if (count === 2) {
          putDailyRecord(env, '2026-08-30', {
            lastUpdated: '2026-09-02T20:05:00.000Z',
            beds: {
              R1: buildBedOccupant(epShared, {
                patientName: 'Shared 12',
                rut: '22.222.222-2',
                admissionDate: '2026-08-25',
              }),
              R4: buildBedOccupant(epNew, {
                bedId: 'R4',
                patientName: 'Nuevo 12',
                rut: '77.777.777-7',
                admissionDate: '2026-08-25',
              }),
            },
          });
        }
      });
      const inc = await readControlMonth(env.hospital, '2026-08', nowSep);
      const d30 = inc.changedDays.find((d: { date: string }) => d.date === '2026-08-30');
      expect(d30?.issues || []).toEqual([]);
    });

    it('fails closed with data-loss when an exclusion omits its date even with recalculated fingerprint (R11-15)', async () => {
      const env = createControllableHospital();
      seedObservedBedDay(env, '2026-09-01', 'ep-r1115', 'C2', '2026-09-04T18:00:00.000Z');
      const init = await readControlMonth(env.hospital, '2026-09', nowOct);
      const rev = init.days['2026-09-01'].revision;
      const unpacked = tamperDayRevisionPayload(env, '2026-09', '2026-09-01', rev, d => {
        d.exclusions = [{ id: 'excl-no-date', reason: 'Sin fecha' }];
      })!;
      const fp15 = await engine.cudyrDayV3Fingerprint({ date: '2026-09-01', ...unpacked });
      tamperDoc(env, dayRevisionPath('2026-09', '2026-09-01', rev), { fingerprint: fp15 });
      patchMonthDay(env, '2026-09', '2026-09-01', { fingerprint: fp15 });
      await expect(readFullMonth(env.hospital, '2026-09', nowOct)).rejects.toMatchObject({
        code: 'data-loss',
      });
    });

    it('fails immediately with data-loss when a conforme revision doc is deleted right before publish tx (R11-19)', async () => {
      const env = createControllableHospital();
      seedObservedBedDay(env, '2026-09-01', 'ep-r1119', 'C2', '2026-09-04T18:00:00.000Z');
      const init = await readControlMonth(env.hospital, '2026-09', nowOct);
      expect(init.days['2026-09-01'].state).toBe('conforme');
      await markDatesDirty(env, ['2026-09-01'], {
        kind: 'manual',
        operationId: 'op-r1119',
        onlyMutable: false,
      });
      env.setBeforeNextTx(async () => {
        env.del(dayRevisionPath('2026-09', '2026-09-01', init.days['2026-09-01'].revision));
      });
      await expect(readControlMonth(env.hospital, '2026-09', nowOct)).rejects.toMatchObject({
        code: 'data-loss',
      });
    });
  });

  describe('Round 12 server & engine invariants', () => {
    const nowSep = new Date('2026-09-05T18:00:00.000Z');
    const nowOct = new Date('2026-10-06T18:00:00.000Z');
    const nowNov = new Date('2026-11-05T18:00:00.000Z');

    it('marks prior month dirty and bumps monthGuard on late capture carrying retroactive discharge in captureContexts (R12-01)', async () => {
      const env = createControllableHospital();
      seedEmptyMonthDays(env, '2026-08', { skip: [30] });
      seedSingleBedDay(env, '2026-08-30', 'ep-r1201', {
        patientName: 'Paciente R1201',
        admissionDate: '2026-08-25',
      });
      setupRayenSyncRecord(
        env,
        '2026-09-02',
        'run-r1201-late',
        {
          discharges: [
            buildDischarge('ep-r1201', '2026-08-31', '00:20', {
              id: 'dis-r1201',
              patientName: 'Paciente R1201',
            }),
          ],
        },
        '2026-09-02T20:00:00.000Z'
      );
      expect(
        (await readControlMonth(env.hospital, '2026-08', nowSep)).days['2026-08-30'].eligible
      ).toBe(1);
      await archiveTestHistoryCapture(env, {
        authorityDate: '2026-09-02',
        runId: 'run-r1201-late',
        clinicalEpisodeId: 'ep-r1201',
        observedAt: '2026-09-02T20:00:00.000Z',
        captureId: 'cap-r1201-late-0001',
        status: 'observed',
      });
      const after = await readControlMonth(env.hospital, '2026-08', nowSep);
      const clean = await readControlMonth(env.cloneCleanSources().hospital, '2026-08', nowSep);
      expect(after.days['2026-08-30'].eligible).toBe(0);
      expect(clean.days['2026-08-30'].eligible).toBe(0);
    });

    it('projects 20:15 evening score despite D+1 01:00 dawn observation so prior month cannot claim XLS cell (R12-02)', async () => {
      const env = createControllableHospital();
      await saveTestSupplement(env, {
        operationId: '00000000-0000-4000-8000-000000120201',
        patientName: 'Paciente R1202',
        document: '11.111.111-1',
        cells: { '2026-10-01': 'C2' },
        importedAt: '2026-10-05T18:00:00.000Z',
        actor: ADMIN_ACTOR,
      });
      seedSingleBedDay(env, '2026-09-30', 'ep-r1202', {
        patientName: 'Paciente R1202',
        admissionDate: '2026-09-25',
      });
      seedSingleBedDay(env, '2026-10-01', 'ep-r1202', {
        patientName: 'Paciente R1202',
        admissionDate: '2026-09-25',
        evaluationScores: buildCudyrEvalScore('C2', '2026-10-01T20:15:00-05:00'),
      });
      putTestObservation(env, 'obs-r1202-dawn', {
        censusDate: '2026-10-01',
        captureCensusDate: '2026-10-02',
        clinicalEpisodeId: 'ep-r1202',
        category: 'D1',
        source: 'Eloísa · Gestión de Camas',
        recordedAt: '2026-10-02T01:00:00-05:00',
        isDeleted: false,
        minimal: true,
      });
      expect(
        (await readControlMonth(env.hospital, '2026-09', nowOct)).days['2026-09-30'].categorized
      ).toBe(0);
    });

    it('refreshes legacy v3 index missing episodeSourceStamps and aborts stale approval (R12-03)', async () => {
      const env = createControllableHospital();
      seedEmptyMonthDays(env, '2026-08', { skip: [30] });
      seedSingleBedDay(env, '2026-08-30', 'ep-r1203', {
        patientName: 'Paciente R1203',
        admissionDate: '2026-08-25',
      });
      putTestVerifiedContext(env, '2026-08', {
        revision: 0,
        reconstructedDays: [
          { date: '2026-08-30', reason: 'Reconstruido R12-03', evidenceHashes: [] },
        ],
      });
      setSingleDischarge(env, '2026-09-01', 'ep-r1203', '2026-08-31', '00:20', {
        id: 'dis-r1203',
        patientName: 'Paciente R1203',
      });
      const init = await readControlMonth(env.hospital, '2026-08', nowSep);
      patchMonthDay(env, '2026-08', '2026-08-30', d => {
        delete d.episodeSourceStamps;
      });
      putDailyRecord(env, '2026-09-01', { lastUpdated: '2026-09-02T10:00:00.000Z' });
      await expect(
        saveTestCensusApproval(env, {
          month: '2026-08',
          days: extractApprovalDays(init),
          operationId: '00000000-0000-4000-8000-000000120301',
          reason: 'Aprobación obsoleta sin sello 01/09.',
        })
      ).rejects.toMatchObject({ code: 'aborted' });
      expect(
        (await readControlMonth(env.hospital, '2026-08', nowSep)).days['2026-08-30'].eligible
      ).toBe(1);
    });

    it('binds determinant observation via Firestore doc.id when internal id field is omitted (R12-04)', async () => {
      const env = createControllableHospital();
      seedEmptyMonthDays(env, '2026-08', { skip: [30] });
      seedSingleBedDay(env, '2026-08-30', 'ep-r1204', {
        patientName: 'Paciente R1204',
        admissionDate: '2026-08-25',
      });
      putTestObservation(env, 'obs-r1204-noid', {
        omitId: true,
        eventKey: 'ev-r1204',
        censusDate: '2026-09-01',
        clinicalEpisodeId: 'ep-r1204',
        source: 'Eloísa · Gestión de Camas',
        recordedAt: '2026-09-01T21:00:00-05:00',
        isDeleted: false,
        captureContexts: [
          {
            clinicalEpisodeId: 'ep-r1204',
            rut: '11.111.111-1',
            patientName: 'Paciente R1204',
            section: 'discharges',
            bedId: 'R1',
            movementId: 'mov-r1204',
            movementDate: '2026-08-31',
            movementTime: '00:25',
          },
        ],
      });
      expect(
        (await readControlMonth(env.hospital, '2026-08', nowSep)).days['2026-08-30'].eligible
      ).toBe(0);
      env.del(observationPath('obs-r1204-noid'));
      expect((await readFullMonth(env.hospital, '2026-08', nowSep)).readIncomplete).toBe(true);
    });

    it('blocks conforme and approval on duplicate obs IDs in 1-part capture or contradictory multi-part totals (R12-05)', async () => {
      const env05a = createControllableHospital();
      seedObservedBedDay(env05a, '2026-08-31', 'ep-r1205a', 'C2', '2026-09-02T18:00:00.000Z');
      putCompleteCapture(env05a, 'cap-ep-r1205a-2026-08-31', {
        censusDate: '2026-08-31',
        clinicalEpisodeId: 'ep-r1205a',
        observedAt: '2026-09-02T18:00:00.000Z',
        observationIds: ['obs-ep-r1205a-2026-08-31', 'obs-ep-r1205a-2026-08-31'],
        captureId: 'run-r1205a',
        totalEvaluations: 1,
        minimal: true,
      });
      const res05a = await readControlMonth(env05a.hospital, '2026-08', nowSep);
      expect(res05a.days['2026-08-31'].state).not.toBe('conforme');
      expect(res05a.days['2026-08-31'].approvable).toBe(false);

      const env05b = createControllableHospital();
      seedObservedBedDay(env05b, '2026-08-31', 'ep-r1205b', 'C2', '2026-09-02T18:00:00.000Z');
      env05b.del(capturePath('cap-ep-r1205b-2026-08-31'));
      for (const [part, obsIds, totalEvaluations] of [
        [0, ['obs-ep-r1205b-2026-08-31'], 2],
        [1, [], 1],
      ] as const) {
        putCompleteCapture(env05b, `cap-r1205b-p${part}`, {
          censusDate: '2026-08-31',
          clinicalEpisodeId: 'ep-r1205b',
          observedAt: '2026-09-02T18:00:00.000Z',
          observationIds: [...obsIds],
          captureId: 'run-r1205b',
          part,
          totalParts: 2,
          totalEvaluations,
          minimal: true,
        });
      }
      const res05b = await readControlMonth(env05b.hospital, '2026-08', nowSep);
      expect(res05b.days['2026-08-31'].state).not.toBe('conforme');
      expect(res05b.days['2026-08-31'].approvable).toBe(false);
    });

    it('blocks conforme and approval on string revision corrections or deleted/altered discharge markers (R12-06, R12-15)', async () => {
      const env06 = createControllableHospital();
      seedObservedBedDay(env06, '2026-09-01', 'ep-r1206', 'C2', '2026-09-04T18:00:00.000Z');
      env06.put(`${HOSPITAL_PATH}/cudyrDischargeCorrections/${dischargeKey('ep-r1206')}`, {
        clinicalEpisodeId: 'ep-r1206',
        revision: '1',
        operationId: '00000000-0000-4000-8000-000000120601',
        actualDischarge: { date: '2026-09-01', time: '00:15', timeZone: 'Pacific/Easter' },
        reason: 'Revisión tipo string.',
      });
      const res06 = await readControlMonth(env06.hospital, '2026-09', nowOct);
      expect(res06.days['2026-09-01'].state).not.toBe('conforme');
      expect(res06.days['2026-09-01'].approvable).toBe(false);

      const env15 = createControllableHospital();
      seedObservedBedDay(env15, '2026-09-01', 'ep-r1215', 'C2', '2026-09-04T18:00:00.000Z');
      await saveTestDischargeCorrection(env15, {
        clinicalEpisodeId: 'ep-r1215',
        authorityDate: '2026-09-01',
        actualDischarge: { date: '2026-09-02', time: '14:00' },
        reason: 'Alta real para probar borrado de marcador R12-15.',
        operationId: '00000000-0000-4000-8000-000000121501',
      });
      env15.del(findDocPath(env15, '/cudyrArchiveVersions/discharge-'));
      const res15 = await readControlMonth(env15.hospital, '2026-09', nowOct);
      expect(res15.days['2026-09-01'].state).not.toBe('conforme');
      expect(res15.days['2026-09-01'].approvable).toBe(false);
    });

    it('degrades control, unchanged, and indicator when official audit doc is missing, legacy, or tampered (R12-07, R12-08, R12-16)', async () => {
      const env = createControllableHospital();
      seedObservedMonth(env, '2026-09', 'ep-r1207', '2026-09-04T18:00:00.000Z');
      const init = await readControlMonth(env.hospital, '2026-09', nowOct);
      const approvalDays = extractApprovalDays(init);
      await saveTestCensusApproval(env, {
        month: '2026-09',
        days: approvalDays,
        operationId: '00000000-0000-4000-8000-000000120701',
        reason: 'Cierre oficial válido R12-07/08/16.',
      });
      const approvedCtrl = await readControlMonth(env.hospital, '2026-09', nowOct);
      expect(approvedCtrl.official?.version).toBeTruthy();

      const auditKey = findDocPath(env, '/cudyrVerifiedContexts/2026-09/revisions/');
      const savedAudit = structuredClone(env.docs.get(auditKey)!.data);
      const savedIdx = structuredClone(getMonthIndex(env, '2026-09'));

      // R12-07: Delete official audit doc -> control AND unchanged request degrade & omit official.
      env.del(auditKey);
      const ctrlUnch = await readMonthProjection(
        env.hospital,
        {
          month: '2026-09',
          detail: 'control',
          knownRevision: approvedCtrl.revision,
          knownDays: extractKnownDays(approvedCtrl),
        },
        nowOct
      );
      expect(ctrlUnch.state).not.toBe('unchanged');
      expect(ctrlUnch.official).toBeUndefined();
      expect(ctrlUnch.readIncomplete).toBe(true);
      expect(ctrlUnch.days['2026-09-01'].approved).toBeUndefined();

      // R12-08: Legacy v3 approval audit doc WITHOUT dayTotals must not pass as Oficial.
      const noTotalsAudit = structuredClone(savedAudit) as {
        review: { censusApproval: Record<string, unknown> };
      };
      delete noTotalsAudit.review.censusApproval.dayTotals;
      env.put(auditKey, noTotalsAudit);
      const legacyVer = canonicalDigest({ policyVersion: 3, month: '2026-09', days: approvalDays });
      patchMonthIndex(env, '2026-09', idx => {
        idx.official = { ...idx.official, version: legacyVer };
        const d1 = idx.days['2026-09-01']!;
        d1.eligible = 8;
        d1.categorized = 7;
        d1.summaryDigest = daySummaryDigest('2026-09', '2026-09-01', d1);
      });
      expect(
        (await readIndicatorSummary(env.hospital, { throughMonth: '2026-09' }, nowOct)).months[
          '2026-09'
        ].quality
      ).not.toBe('Oficial');

      // R12-16: Altering days['2026-09-01'].approved.approvedBy fails control & indicator.
      env.put(auditKey, savedAudit);
      env.put(monthIndexPath('2026-09'), savedIdx);
      patchMonthDay(env, '2026-09', '2026-09-01', d => {
        d.approved = { ...d.approved, approvedBy: 'Otro' };
      });
      const ctrl16 = await readControlMonth(env.hospital, '2026-09', nowOct);
      expect(ctrl16.official).toBeUndefined();
      expect(ctrl16.readIncomplete).toBe(true);
      expect(
        (await readIndicatorSummary(env.hospital, { throughMonth: '2026-09' }, nowOct)).months[
          '2026-09'
        ].quality
      ).not.toBe('Oficial');
    });

    it('fails Read 1 with data-loss when a frozen conforme revision doc is deleted mid-publish (R12-17)', async () => {
      const env = createControllableHospital();
      seedObservedBedDay(env, '2026-09-01', 'ep-r1217-1', 'C2', '2026-09-04T18:00:00.000Z');
      seedSingleBedDay(env, '2026-09-02', 'ep-r1217-2', {
        bedId: 'R2',
        patientName: 'Pendiente 02',
        rut: '22.222.222-2',
        admissionDate: '2026-09-01',
      });
      const init = await readControlMonth(env.hospital, '2026-09', nowOct);
      expect(init.days['2026-09-01'].state).toBe('conforme');
      expect(init.days['2026-09-02'].state).toBe('pending');
      putDailyRecord(env, '2026-09-02', { lastUpdated: '2026-09-05T10:00:00.000Z' });
      env.setBeforeNextTx(async () => {
        env.del(dayRevisionPath('2026-09', '2026-09-01', init.days['2026-09-01'].revision));
      });
      await expect(readControlMonth(env.hospital, '2026-09', nowOct)).rejects.toMatchObject({
        code: 'data-loss',
      });
    });

    it('isolates documentary conflict on 01/10 without contaminating 02/10 on clean recalculation (R12-19)', async () => {
      const env = createControllableHospital();
      const savedSup = await saveTestSupplement(env, {
        operationId: '00000000-0000-4000-8000-000000121901',
        patientName: 'Paciente R1219',
        document: '11.111.111-1',
        cells: { '2026-10-02': 'C2' },
        importedAt: '2026-10-05T18:00:00.000Z',
        actor: ADMIN_ACTOR,
      });
      seedObservedBedDay(env, '2026-10-02', 'ep-r1219', 'C2', '2026-10-04T18:00:00.000Z', {
        recordedAt: '2026-10-02T20:15:00-05:00',
      });
      putTestVerifiedContext(env, '2026-10', {
        reviewedBy: ADMIN_ACTOR,
        updatedAt: '2026-10-06T19:20:00.000Z',
        entries: [
          buildVerifiedContextEntry('2026-10-01', 'ep-r1219', savedSup.id, {
            reason: 'Prueba no contaminación R12-19.',
          }),
        ],
        reconstructedDays: [
          { date: '2026-10-01', reason: 'Reconstruido R12-19', evidenceHashes: [] },
        ],
      });
      const clean = await readControlMonth(env.hospital, '2026-10', nowNov);
      expect(clean.days['2026-10-01'].state).toBe('pending');
      expect(clean.days['2026-10-02'].state).toBe('conforme');
    });
  });
});
