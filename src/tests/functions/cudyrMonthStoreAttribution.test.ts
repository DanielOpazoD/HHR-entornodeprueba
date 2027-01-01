import { createRequire } from 'node:module';
import { gunzipSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { supplementBytes, supplementRequest } from '@/tests/fixtures/cudyrSupplementFixture';
import {
  createControllableHospital,
  seedDay,
  seedObservedBedDay,
} from '@/tests/support/cudyrMonthStoreHospital';

const require = createRequire(import.meta.url);
const { readMonthProjection } = require('../../../functions/lib/cudyr/cudyrMonthStore.js');
const {
  readIndicatorSummary,
  readRecoveryPlan,
} = require('../../../functions/lib/cudyr/cudyrMonthQueries.js');
const {
  readMonthIndicesForDatesInTx,
  applyDirtyMarksToMonthsInTx,
} = require('../../../functions/lib/cudyr/cudyrMonthInvalidation.js');
const {
  saveCudyrCensusApproval,
} = require('../../../functions/lib/cudyr/cudyrCensusApprovalStore.js');
const { sourceVersion } = require('../../../functions/lib/cudyr/cudyrOfficialReportStore.js');
const { saveCudyrSupplement } = require('../../../functions/lib/cudyr/cudyrSupplementStore.js');
const { saveDischargeCorrection } = require('../../../functions/lib/cudyr/cudyrDischargeStore.js');
const { dischargeKey } = require('../../../functions/lib/cudyr/cudyrDischargeContract.js');
const {
  createCudyrHistoryFunctions,
} = require('../../../functions/lib/cudyr/cudyrHistoryFunctions.js');
const { createHash } = require('node:crypto');

describe('cudyrMonthStore: atribución nocturna, altas tardías y aprobación concurrente', () => {
  it('restores continuity after removing anchor discharge (R7-01), reconciles first-night recovery with live D02 discharge (R7-02), discovers frozen siblings for captureContexts on empty census (R7-03), loads corrections for Pass-B episodes (R7-04), and handles corrupt gzip payloads cleanly (R7-15)', async () => {
    // R7-01: Extend R6-04 — exclude D02 via 17:15 discharge on D01, then REMOVE discharge on D01 -> D02 MUST recover 1 eligible!
    const env01 = createControllableHospital();
    const ep01 = 'ep-r701-cont';
    seedDay(env01, '2026-09-01', ep01, 'C2', '2026-09-05T18:00:00.000Z');
    seedDay(env01, '2026-09-03', ep01, 'C2', '2026-09-05T18:00:00.000Z');
    const now01 = new Date('2026-09-06T19:00:00.000Z');
    const r01Init = await readMonthProjection(
      env01.hospital,
      { month: '2026-09', detail: 'control' },
      now01
    );
    expect(r01Init.days['2026-09-02'].eligible).toBe(1);
    const d01Orig = env01.docs.get('hospitals/hanga_roa/dailyRecords/2026-09-01')!.data;
    env01.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
      ...d01Orig,
      lastUpdated: '2026-09-06T19:10:00.000Z',
      discharges: [
        {
          id: 'dis-r701-01',
          bedId: 'H1C1',
          bedName: 'H1C1',
          patientName: 'Paciente Concurrencia',
          rut: '11.111.111-1',
          time: '17:15',
          movementDate: '2026-09-01',
          clinicalEpisodeId: ep01,
        },
      ],
    });
    const r01Excl = await readMonthProjection(
      env01.hospital,
      { month: '2026-09', detail: 'control' },
      now01
    );
    expect(r01Excl.days['2026-09-02'].eligible).toBe(0);
    // Now REMOVE the discharge from D01 -> D02 retained flanking episodeSourceStamps and MUST restore 1 eligible!
    env01.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
      ...d01Orig,
      lastUpdated: '2026-09-06T19:20:00.000Z',
      discharges: [],
    });
    const r01Restored = await readMonthProjection(
      env01.hospital,
      { month: '2026-09', detail: 'control' },
      now01
    );
    const r01Clean = await readMonthProjection(
      env01.cloneCleanSources().hospital,
      { month: '2026-09', detail: 'control' },
      now01
    );
    expect(r01Restored.days['2026-09-02'].eligible).toBe(1);
    expect(r01Clean.days['2026-09-02'].eligible).toBe(1);

    // R7-02: First-night recovered D01 (mutable) + conforme D02 -> add 00:30 discharge on D02 -> D01 MUST drop to 0 eligible!
    const env02 = createControllableHospital();
    const ep02 = 'ep-r702-fn';
    env02.put('hospitals/hanga_roa/dailyRecords/2026-10-02', {
      date: '2026-10-02',
      lastUpdated: '2026-10-02T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R702',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep02,
          bedMode: 'Cama',
          admissionDate: '2026-10-01',
          admissionTime: '10:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env02.put('hospitals/hanga_roa/cudyrHistory/obs-r702-02', {
      schemaVersion: 1,
      id: 'obs-r702-02',
      eventKey: 'ev-r702-02',
      censusDate: '2026-10-02',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-10-03T18:00:00.000Z',
      lastVerifiedAt: '2026-10-03T18:00:00.000Z',
      firstCapturedBy: 'n@example.com',
      firstCaptureRunId: 'run-r702',
      lastVerifiedRunId: 'run-r702',
      captureCensusDate: '2026-10-02',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: ep02,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r702-02',
        category: 'C2',
        recordedAt: '2026-10-03T01:00:00-05:00',
        author: 'Enf',
      },
    });
    env02.put('hospitals/hanga_roa/cudyrCaptures/cap-r702-02', {
      schemaVersion: 1,
      id: 'cap-r702-02',
      censusDate: '2026-10-02',
      observationIds: ['obs-r702-02'],
      receivedAt: '2026-10-03T18:00:00.000Z',
      receivedBy: 'n@example.com',
      verifiedRunId: 'run-r702',
      captureContexts: [],
      capture: {
        id: 'cap-r702-02-grp1',
        clinicalEpisodeId: ep02,
        sourceRunId: 'run-r702',
        observedAt: '2026-10-03T18:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 1,
      },
    });
    const sup02Base = supplementRequest();
    const sup02Report = {
      ...sup02Base.report,
      patients: [
        {
          ...sup02Base.report.patients[0]!,
          patientName: 'Paciente R702',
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
    const savedSup02 = await saveCudyrSupplement({
      hospital: env02.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env02.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        ...sup02Base,
        operationId: '00000000-0000-4000-8000-000000070201',
        file: { name: 'r702.xls', base64: supplementBytes(sup02Report) },
        report: sup02Report,
        capture: { source: 'extension_monthly_report', observedAt: '2026-10-03T18:00:00Z' },
      },
    });
    const sup02Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup02.id}`;
    env02.put(sup02Path, {
      ...env02.docs.get(sup02Path)!.data,
      importedAt: '2026-10-03T18:00:00.000Z',
    });
    const now02 = new Date('2026-10-05T19:00:00.000Z');
    const r02Before = await readMonthProjection(
      env02.hospital,
      { month: '2026-10', detail: 'control' },
      now02
    );
    expect(r02Before.days['2026-10-01'].eligible).toBe(1);
    expect(r02Before.days['2026-10-02'].state).toBe('conforme');
    // Now add a 00:30 discharge on 2026-10-02 (before the 01:00 cutoff for 2026-10-01!)
    const d02Orig = env02.docs.get('hospitals/hanga_roa/dailyRecords/2026-10-02')!.data;
    env02.put('hospitals/hanga_roa/dailyRecords/2026-10-02', {
      ...d02Orig,
      lastUpdated: '2026-10-05T19:10:00.000Z',
      discharges: [
        {
          id: 'dis-r702-02',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente R702',
          rut: '11.111.111-1',
          time: '00:30',
          movementDate: '2026-10-02',
          clinicalEpisodeId: ep02,
        },
      ],
    });
    const r02After = await readMonthProjection(
      env02.hospital,
      { month: '2026-10', detail: 'control' },
      now02
    );
    const r02Clean = await readMonthProjection(
      env02.cloneCleanSources().hospital,
      { month: '2026-10', detail: 'control' },
      now02
    );
    expect(r02After.days['2026-10-01'].eligible).toBe(0);
    expect(r02Clean.days['2026-10-01'].eligible).toBe(0);

    // R7-03: Empty-census D02 gains episode ONLY via captureContexts while frozen conforme D01 has 17:15 discharge!
    const env03 = createControllableHospital();
    const ep03 = 'ep-r703-ctx';
    seedDay(env03, '2026-08-01', ep03, 'C2', '2026-08-04T18:00:00.000Z');
    env03.put('hospitals/hanga_roa/dailyRecords/2026-08-02', {
      date: '2026-08-02',
      lastUpdated: '2026-08-02T23:00:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    const now03 = new Date('2026-08-05T19:00:00.000Z');
    await readMonthProjection(env03.hospital, { month: '2026-08', detail: 'control' }, now03);
    // Reopen D02 (dirty) + add captureContexts-only observation/capture for ep03 on D02 + add 17:15 discharge on D01!
    const idx03 = env03.docs.get('hospitals/hanga_roa/cudyrMonths/2026-08')!.data as {
      days: Record<string, Record<string, unknown>>;
    };
    idx03.days['2026-08-02'].dirty = {
      kind: 'capture',
      operationId: 'op-703',
      at: now03.toISOString(),
    };
    env03.put('hospitals/hanga_roa/cudyrHistory/obs-r703-02', {
      schemaVersion: 1,
      id: 'obs-r703-02',
      eventKey: 'ev-r703-02',
      censusDate: '2026-08-02',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-08-04T18:00:00.000Z',
      lastVerifiedAt: '2026-08-04T18:00:00.000Z',
      firstCapturedBy: 'n@example.com',
      firstCaptureRunId: 'run-r703',
      lastVerifiedRunId: 'run-r703',
      captureCensusDate: '2026-08-02',
      captureContexts: [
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
      ],
      evaluation: {
        clinicalEpisodeId: ep03,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r703-02',
        category: 'C2',
        recordedAt: '2026-08-03T01:00:00-06:00',
        author: 'Enf',
      },
    });
    env03.put('hospitals/hanga_roa/cudyrCaptures/cap-r703-02', {
      schemaVersion: 1,
      id: 'cap-r703-02',
      censusDate: '2026-08-02',
      observationIds: ['obs-r703-02'],
      receivedAt: '2026-08-04T18:00:00.000Z',
      receivedBy: 'n@example.com',
      verifiedRunId: 'run-r703',
      captureContexts: [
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
      ],
      capture: {
        id: 'cap-r703-02-grp1',
        clinicalEpisodeId: ep03,
        sourceRunId: 'run-r703',
        observedAt: '2026-08-04T18:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 1,
      },
    });
    const d01Old03 = env03.docs.get('hospitals/hanga_roa/dailyRecords/2026-08-01')!.data;
    env03.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      ...d01Old03,
      lastUpdated: '2026-08-05T19:30:00.000Z',
      discharges: [
        {
          id: 'dis-r703-01',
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
    expect(inc03.days['2026-08-02'].eligible).toBe(0);
    expect(clean03.days['2026-08-02'].eligible).toBe(0);

    // R7-04: Pass B promoted D30 gains a new episode R4 with a pre-existing discharge correction to 31/08 -> MUST load R4's correction!
    const env04 = createControllableHospital();
    const ep04Shared = 'ep-r704-shared';
    const ep04New = 'ep-r704-new';
    const bedOther29 = {
      R2: {
        bedId: 'R2',
        patientName: 'Otro 29',
        rut: '44.444.444-4',
        documentType: 'RUT',
        clinicalEpisodeId: 'ep-r704-o29',
        bedMode: 'Cama',
        admissionDate: '2026-08-25',
        admissionTime: '08:00',
      },
    };
    const bed30Init = {
      R1: {
        bedId: 'R1',
        patientName: 'Shared 30',
        rut: '22.222.222-2',
        documentType: 'RUT',
        clinicalEpisodeId: ep04Shared,
        bedMode: 'Cama',
        admissionDate: '2026-08-25',
        admissionTime: '08:00',
      },
    };
    const bed30NewR4 = {
      R4: {
        bedId: 'R4',
        patientName: 'Nuevo R4',
        rut: '77.777.777-7',
        documentType: 'RUT',
        clinicalEpisodeId: ep04New,
        bedMode: 'Cama',
        admissionDate: '2026-08-25',
        admissionTime: '08:00',
      },
    };
    env04.put('hospitals/hanga_roa/dailyRecords/2026-08-29', {
      date: '2026-08-29',
      lastUpdated: '2026-08-29T23:00:00.000Z',
      beds: bedOther29,
      discharges: [],
      transfers: [],
      cma: [],
    });
    env04.put('hospitals/hanga_roa/dailyRecords/2026-08-30', {
      date: '2026-08-30',
      lastUpdated: '2026-08-30T23:00:00.000Z',
      beds: bed30Init,
      discharges: [],
      transfers: [],
      cma: [],
    });
    const now04 = new Date('2026-09-02T19:00:00.000Z');
    // Pre-existing authority census on 2026-09-01 + correction for ep04New (actual discharge 2026-08-31 14:00)!
    env04.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
      date: '2026-09-01',
      lastUpdated: '2026-09-01T23:00:00.000Z',
      beds: bed30NewR4,
      discharges: [],
      transfers: [],
      cma: [],
    });
    await saveDischargeCorrection({
      hospital: env04.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env04.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        kind: 'correct-discharge',
        schemaVersion: 1,
        confirmed: true,
        clinicalEpisodeId: ep04New,
        authorityDate: '2026-09-01',
        actualDischarge: { date: '2026-08-31', time: '14:00', timeZone: 'Pacific/Easter' },
        reason: 'Alta real del episodio R4 verificada el 31/08 a las 14:00.',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000070401',
      },
    });
    await readMonthProjection(env04.hospital, { month: '2026-08', detail: 'control' }, now04);
    // Discharge ep04Shared on D29 -> Pass A reads D29 + D30(neighbor), Pass B promotes D30 where R4 appears!
    env04.put('hospitals/hanga_roa/dailyRecords/2026-08-29', {
      date: '2026-08-29',
      lastUpdated: '2026-09-02T20:00:00.000Z',
      beds: bedOther29,
      discharges: [
        {
          id: 'dis-r704-29',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Shared 30',
          rut: '22.222.222-2',
          time: '14:00',
          movementDate: '2026-08-29',
          clinicalEpisodeId: ep04Shared,
        },
      ],
      transfers: [],
      cma: [],
    });
    let d30Reads04 = 0;
    const origGetAll04 = env04.hospital.firestore.getAll;
    env04.hospital.firestore.getAll = async (...args: unknown[]) => {
      const last = args[args.length - 1];
      const isFieldMask = Boolean(last && typeof last === 'object' && 'fieldMask' in last);
      if (
        !isFieldMask &&
        args.some(r => (r as { path?: string })?.path?.endsWith('/dailyRecords/2026-08-30'))
      ) {
        d30Reads04 += 1;
        if (d30Reads04 === 2) {
          env04.put('hospitals/hanga_roa/dailyRecords/2026-08-30', {
            date: '2026-08-30',
            lastUpdated: '2026-09-02T20:05:00.000Z',
            beds: { ...bed30Init, ...bed30NewR4 },
            discharges: [
              {
                id: 'dis-r704-r4',
                bedId: 'R4',
                bedName: 'R4',
                patientName: 'Nuevo R4',
                rut: '77.777.777-7',
                time: '10:00',
                movementDate: '2026-08-30',
                clinicalEpisodeId: ep04New,
              },
            ],
            transfers: [],
            cma: [],
          });
        }
      }
      return origGetAll04(...args);
    };
    const inc04 = await readMonthProjection(
      env04.hospital,
      { month: '2026-08', detail: 'control' },
      now04
    );
    const clean04 = await readMonthProjection(
      env04.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      now04
    );
    // R4's correction (31/08 14:00) overrides the 30/08 system discharge -> 1 eligible, pending!
    expect(inc04.days['2026-08-30'].eligible).toBe(1);
    expect(clean04.days['2026-08-30'].eligible).toBe(1);
    expect(inc04.days['2026-08-30'].state).toBe('pending');

    // R7-15: Corrupt gzip bytes on a mutable revision self-heals cleanly; corrupt gzip on conforme fails with `data-loss` (never Z_DATA_ERROR)!
    const revPathMutable = 'hospitals/hanga_roa/cudyrMonths/2026-08/days/2026-08-30_r2';
    const curRevDoc = env04.docs.get(revPathMutable)?.data;
    if (curRevDoc) {
      env04.put(revPathMutable, { ...curRevDoc, payload: Buffer.from('bad-gzip') });
      const healed15 = await readMonthProjection(
        env04.hospital,
        { month: '2026-08', detail: 'control' },
        now04
      );
      expect(healed15.days['2026-08-30'].revision).toBeGreaterThan(2);
    }
    const revPathConforme = 'hospitals/hanga_roa/cudyrMonths/2026-08/days/2026-08-01_r1';
    const confDoc = env03.docs.get(revPathConforme)!.data;
    env03.put(revPathConforme, { ...confDoc, payload: Buffer.from('bad-gzip') });
    await expect(
      readMonthProjection(env03.hospital, { month: '2026-08', detail: 'control' }, now03)
    ).rejects.toMatchObject({ code: 'data-loss' });
  });

  it('catches evaluationScores evening attribution conflict (R7-05), guards concurrent v2 prevMonth publish (R7-06), verifies v2 report digest (R7-07), and rejects missing capture observations or correction audit from initial materialization (R7-08)', async () => {
    // R7-05 + R7-06 + R7-07: Cross-month Policy v2 official report checks!
    const env05 = createControllableHospital();
    const ep05 = 'ep-r705-evalscore';
    env05.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R705',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep05,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
          evaluationScores: {
            cudyr: {
              category: 'C2',
              source: 'Eloísa · Gestión de Camas',
              recordedAt: '2026-10-01T20:15:00-05:00',
              recordedDate: '2026-10-01',
              author: 'Enf',
            },
          },
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const v2Payload05 = {
      schemaVersion: 1,
      from: '2026-09-01',
      to: '2026-09-30',
      generatedAt: '2026-10-02T18:00:00.000Z',
      rows: [
        {
          date: '2026-09-30',
          clinicalEpisodeId: ep05,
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
    const v2SrcVer05 = await sourceVersion(env05.hospital, '2026-09');
    const v2Ver05 = createHash('sha256')
      .update(JSON.stringify([v2SrcVer05, v2Payload05]))
      .digest('hex');
    const v2Doc05 = {
      schemaVersion: 1,
      policyVersion: 2,
      month: '2026-09',
      version: v2Ver05,
      sourceVersion: v2SrcVer05,
      savedAt: '2026-10-02T18:00:00.000Z',
      encoding: 'gzip-base64',
      report: gzipSync(Buffer.from(JSON.stringify(v2Payload05), 'utf8')).toString('base64'),
    };
    const now05 = new Date('2026-10-05T19:00:00.000Z');
    // R7-06: Publish v2 official report of September MID-MATERIALIZATION (right before October's publish tx)!
    env05.setBeforeNextTx(async () => {
      env05.put('hospitals/hanga_roa/cudyrOfficialReports/2026-09', v2Doc05);
    });
    const octR705 = await readMonthProjection(
      env05.hospital,
      { month: '2026-10', detail: 'control' },
      now05
    );
    // R7-05 & R7-06: Retried with newly published v2 predecessor AND caught evaluationScores.cudyr evening conflict!
    expect(octR705.days['2026-10-01'].state).toBe('pending');
    expect(octR705.days['2026-10-01'].reason).toBe('identity_conflict');

    // R7-07: Tamper ONLY `report` bytes on v2 official doc (rows: []) while keeping `version` & `sourceVersion`!
    const tamperedPayload07 = { ...v2Payload05, rows: [] };
    env05.put('hospitals/hanga_roa/cudyrOfficialReports/2026-09', {
      ...v2Doc05,
      report: gzipSync(Buffer.from(JSON.stringify(tamperedPayload07), 'utf8')).toString('base64'),
    });
    const indTampered07 = await readIndicatorSummary(
      env05.hospital,
      { throughMonth: '2026-09' },
      now05
    );
    // Indicator MUST NOT report 'Oficial' on tampered v2 bytes!
    expect(indTampered07.months['2026-09'].quality).not.toBe('Oficial');
    // And October re-materializing against tampered v2 predecessor MUST fail closed with `data-loss`!
    const idxOct05 = env05.docs.get('hospitals/hanga_roa/cudyrMonths/2026-10')!.data as {
      days: Record<string, Record<string, unknown>>;
    };
    idxOct05.days['2026-10-01'].dirty = {
      kind: 'manual',
      operationId: 'op-707',
      at: now05.toISOString(),
    };
    await expect(
      readMonthProjection(env05.hospital, { month: '2026-10', detail: 'control' }, now05)
    ).rejects.toMatchObject({ code: 'data-loss' });

    // R7-08: Pre-materialization missing observation referenced by capture AND missing audit for correction rev 1!
    const env08 = createControllableHospital();
    const ep08 = 'ep-r708-orphans';
    seedDay(env08, '2026-10-01', ep08, 'C2', '2026-10-04T18:00:00.000Z');
    // Delete the observation BEFORE first materialization while capture still lists `observationIds: ['obs-2026-10-01']`!
    env08.del('hospitals/hanga_roa/cudyrHistory/obs-2026-10-01');
    const fullMissingObs08 = await readMonthProjection(
      env08.hospital,
      { month: '2026-10', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(fullMissingObs08.readIncomplete).toBe(true);

    // Subcase B: Restore observation, add discharge correction rev 1, then delete its audit doc BEFORE materialization!
    const env08b = createControllableHospital();
    const ep08b = 'ep-r708-corr';
    seedDay(env08b, '2026-10-01', ep08b, 'C2', '2026-10-04T18:00:00.000Z');
    await saveDischargeCorrection({
      hospital: env08b.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env08b.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        kind: 'correct-discharge',
        schemaVersion: 1,
        confirmed: true,
        clinicalEpisodeId: ep08b,
        authorityDate: '2026-10-01',
        actualDischarge: { date: '2026-10-02', time: '14:00', timeZone: 'Pacific/Easter' },
        reason: 'Corrección de prueba para verificar auditoría faltante R7-08.',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000070801',
      },
    });
    for (const k of [...env08b.docs.keys()]) {
      if (k.includes('/cudyrDischargeAudit/')) env08b.del(k);
    }
    const fullMissingAudit08 = await readMonthProjection(
      env08b.hospital,
      { month: '2026-10', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(fullMissingAudit08.readIncomplete).toBe(true);
  });

  it('replaces mutable target movements on frozen anchors in continuity & first-night (R8-01) and propagates late discharges added to initially empty conforme days (R8-02)', async () => {
    // R8-01a: Continuity — D01 stays mutable (epPend), D01 initially discharges epA at 17:15, D03 freezes conforme with epA!
    // When D01 removes epA's discharge, D02 continuity MUST recover epA (eligible: 1), matching clean rebuild!
    const env01 = createControllableHospital();
    const epA = 'ep-r801-cont';
    const epPend = 'ep-r801-pend';
    const bedEpA = {
      bedId: 'R1',
      patientName: 'Paciente Concurrencia',
      rut: '11.111.111-1',
      documentType: 'RUT',
      clinicalEpisodeId: epA,
      bedMode: 'Cama',
      admissionDate: '2026-08-01',
      admissionTime: '08:00',
    };
    const bedPend = {
      bedId: 'R2',
      patientName: 'Pendiente R801',
      rut: '22.222.222-2',
      documentType: 'RUT',
      clinicalEpisodeId: epPend,
      bedMode: 'Cama',
      admissionDate: '2026-09-28',
      admissionTime: '08:00',
    };
    env01.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T23:00:00.000Z',
      beds: { R1: bedEpA, R2: bedPend },
      discharges: [
        {
          id: 'dis-r801-01',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente Concurrencia',
          rut: '11.111.111-1',
          time: '17:15',
          movementDate: '2026-10-01',
          clinicalEpisodeId: epA,
        },
      ],
      transfers: [],
      cma: [],
    });
    // D02 intentionally absent (`sin_censo`)
    seedDay(env01, '2026-10-03', epA, 'C2', '2026-10-05T18:00:00.000Z');
    const now01 = new Date('2026-10-06T19:00:00.000Z');
    const init01 = await readMonthProjection(
      env01.hospital,
      { month: '2026-10', detail: 'control' },
      now01
    );
    expect(init01.days['2026-10-01'].state).toBe('pending');
    expect(init01.days['2026-10-03'].state).toBe('conforme');
    expect(init01.days['2026-10-02'].eligible).toBe(0);

    // Remove epA's discharge from mutable D01 while D03 remains frozen conforme!
    env01.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-06T19:30:00.000Z',
      beds: { R1: bedEpA, R2: bedPend },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const inc01 = await readMonthProjection(
      env01.hospital,
      { month: '2026-10', detail: 'control' },
      now01
    );
    const clean01 = await readMonthProjection(
      env01.cloneCleanSources().hospital,
      { month: '2026-10', detail: 'control' },
      now01
    );
    expect(inc01.days['2026-10-02'].eligible).toBe(1);
    expect(clean01.days['2026-10-02'].eligible).toBe(1);

    // R8-01b: First-night recovery — D01 stays mutable (epPend) & discharges epB (admitted D01 08:00) at 17:15;
    // D02 freezes conforme with epB; supplement has 2026-10-02 C2 (first night D01). Removing D01 discharge MUST match clean rebuild!
    const env01b = createControllableHospital();
    const epB = 'ep-r801-fn';
    const baseSup01b = supplementRequest();
    baseSup01b.report.patients[0] = {
      ...baseSup01b.report.patients[0],
      patientName: 'Paciente R801B',
      document: '33.333.333-3',
      days: baseSup01b.report.patients[0].days.map(d =>
        d.sourceDate === '2026-10-02'
          ? { ...d, originalValue: 'C2', category: 'C2', state: 'category' as const }
          : { ...d, originalValue: '', category: null, state: 'blank' as const }
      ),
    };
    baseSup01b.file.base64 = supplementBytes(baseSup01b.report);
    const savedSup01b = await saveCudyrSupplement({
      hospital: env01b.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env01b.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        ...baseSup01b,
        operationId: '00000000-0000-4000-8000-000000080199',
        capture: {
          source: 'extension_monthly_report' as const,
          observedAt: '2026-10-05T18:00:00Z',
        },
      },
    });
    const sup01bPath = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup01b.id}`;
    env01b.put(sup01bPath, {
      ...env01b.docs.get(sup01bPath)!.data,
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    const bedEpB = {
      bedId: 'R1',
      patientName: 'Paciente R801B',
      rut: '33.333.333-3',
      documentType: 'RUT',
      clinicalEpisodeId: epB,
      bedMode: 'Cama',
      admissionDate: '2026-10-01',
      admissionTime: '08:00',
    };
    const bedPendReview = {
      ...bedPend,
      admissionDate: '',
      admissionTime: '',
    };
    env01b.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T23:00:00.000Z',
      beds: { R2: bedPendReview },
      discharges: [
        {
          id: 'dis-r801b-01',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente R801B',
          rut: '33.333.333-3',
          time: '17:15',
          movementDate: '2026-10-01',
          clinicalEpisodeId: epB,
        },
      ],
      transfers: [],
      cma: [],
    });
    env01b.put('hospitals/hanga_roa/dailyRecords/2026-10-02', {
      date: '2026-10-02',
      lastUpdated: '2026-10-02T23:00:00.000Z',
      beds: { R1: bedEpB },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env01b.put('hospitals/hanga_roa/cudyrHistory/obs-r801b-02', {
      schemaVersion: 1,
      id: 'obs-r801b-02',
      eventKey: 'ev-r801b-02',
      censusDate: '2026-10-02',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-10-04T18:00:00.000Z',
      lastVerifiedAt: '2026-10-04T18:00:00.000Z',
      firstCapturedBy: 'n@example.com',
      firstCaptureRunId: 'run-r801b',
      lastVerifiedRunId: 'run-r801b',
      captureCensusDate: '2026-10-02',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: epB,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r801b-02',
        category: 'C2',
        recordedAt: '2026-10-03T01:00:00-05:00',
        author: 'Enf',
      },
    });
    env01b.put('hospitals/hanga_roa/cudyrCaptures/cap-r801b-02', {
      schemaVersion: 1,
      id: 'cap-r801b-02',
      censusDate: '2026-10-02',
      observationIds: ['obs-r801b-02'],
      receivedAt: '2026-10-04T18:00:00.000Z',
      receivedBy: 'n@example.com',
      verifiedRunId: 'run-r801b',
      captureContexts: [],
      capture: {
        id: 'cg-r801b-02',
        clinicalEpisodeId: epB,
        sourceRunId: 'run-r801b',
        observedAt: '2026-10-04T18:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 1,
      },
    });
    const init01b = await readMonthProjection(
      env01b.hospital,
      { month: '2026-10', detail: 'control' },
      now01
    );
    expect(init01b.days['2026-10-01'].state).toBe('pending');
    expect(init01b.days['2026-10-02'].state).toBe('conforme');
    expect(init01b.days['2026-10-01'].eligible).toBe(0);
    // Remove epB's discharge from mutable D01!
    env01b.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-06T19:30:00.000Z',
      beds: { R2: bedPendReview },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const inc01b = await readMonthProjection(
      env01b.hospital,
      { month: '2026-10', detail: 'control' },
      now01
    );
    const clean01b = await readMonthProjection(
      env01b.cloneCleanSources().hospital,
      { month: '2026-10', detail: 'control' },
      now01
    );
    expect(inc01b.days['2026-10-01'].eligible).toBe(clean01b.days['2026-10-01'].eligible);
    expect(inc01b.days['2026-10-01'].eligible).toBe(1);

    // R8-02: D01 starts EMPTY and freezes `conforme` (episodeKeys: []); D02 has pending ep02.
    // Adding 17:15 discharge for ep02 on D01 + completing D02 capture MUST yield 0/0 (matching clean rebuild)!
    const env02 = createControllableHospital();
    const ep02 = 'ep-r802-late';
    env02.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      date: '2026-08-01',
      lastUpdated: '2026-08-01T23:00:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    env02.put('hospitals/hanga_roa/dailyRecords/2026-08-02', {
      date: '2026-08-02',
      lastUpdated: '2026-08-02T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R802',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep02,
          bedMode: 'Cama',
          admissionDate: '2026-07-30',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const now02 = new Date('2026-08-05T19:00:00.000Z');
    const init02 = await readMonthProjection(
      env02.hospital,
      { month: '2026-08', detail: 'control' },
      now02
    );
    expect(init02.days['2026-08-01'].state).toBe('conforme');
    expect(init02.days['2026-08-02'].state).toBe('pending');

    // Edit initially-empty conforme D01 to add a 17:15 discharge for ep02, AND complete capture on D02!
    env02.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      date: '2026-08-01',
      lastUpdated: '2026-08-05T19:30:00.000Z',
      beds: {},
      discharges: [
        {
          id: 'dis-r802-01',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente R802',
          rut: '11.111.111-1',
          time: '17:15',
          movementDate: '2026-08-01',
          clinicalEpisodeId: ep02,
        },
      ],
      transfers: [],
      cma: [],
    });
    env02.put('hospitals/hanga_roa/cudyrHistory/obs-r802-02', {
      schemaVersion: 1,
      id: 'obs-r802-02',
      eventKey: 'ev-r802-02',
      censusDate: '2026-08-02',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-08-04T18:00:00.000Z',
      lastVerifiedAt: '2026-08-04T18:00:00.000Z',
      firstCapturedBy: 'n@example.com',
      firstCaptureRunId: 'run-r802',
      lastVerifiedRunId: 'run-r802',
      captureCensusDate: '2026-08-02',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: ep02,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r802-02',
        category: 'C2',
        recordedAt: '2026-08-03T01:00:00-06:00',
        author: 'Enf',
      },
    });
    env02.put('hospitals/hanga_roa/cudyrCaptures/cap-r802-02', {
      schemaVersion: 1,
      id: 'cap-r802-02',
      censusDate: '2026-08-02',
      observationIds: ['obs-r802-02'],
      receivedAt: '2026-08-04T18:00:00.000Z',
      receivedBy: 'n@example.com',
      verifiedRunId: 'run-r802',
      captureContexts: [],
      capture: {
        id: 'cg-r802-02',
        clinicalEpisodeId: ep02,
        sourceRunId: 'run-r802',
        observedAt: '2026-08-04T18:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 1,
      },
    });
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
    expect(inc02.days['2026-08-02'].eligible).toBe(0);
    expect(inc02.days['2026-08-02'].categorized).toBe(0);
    expect(clean02.days['2026-08-02'].eligible).toBe(0);
    expect(clean02.days['2026-08-02'].categorized).toBe(0);
  });

  it('prevents order-dependent evening cell theft (R8-03), detects raw evaluationScores conflict before XLS replacement (R8-04), blocks missing-obs freeze (R8-05), verifies discharge audit chain & agreement (R8-06), checks v2 digest in recovery plan (R8-11), and validates payload shape (R8-12)', async () => {
    const actor = { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' };
    const nowOct = new Date('2026-10-06T19:00:00.000Z');
    const mkOctSupplement = (rut: string, name: string, cat: string, opSuffix: string) => {
      const base = supplementRequest();
      base.report.patients[0] = {
        ...base.report.patients[0],
        patientName: name,
        document: rut,
        days: base.report.patients[0].days.map(d =>
          d.sourceDate === '2026-10-01'
            ? { ...d, originalValue: cat, category: cat, state: 'category' as const }
            : { ...d, originalValue: '', category: null, state: 'blank' as const }
        ),
      };
      base.file.base64 = supplementBytes(base.report);
      return {
        ...base,
        operationId: `00000000-0000-4000-8000-00000008${opSuffix}`,
        capture: {
          source: 'extension_monthly_report' as const,
          observedAt: '2026-10-05T18:00:00Z',
        },
      };
    };

    // R8-03: October materialized BEFORE September with `evaluationScores.cudyr` at 20:15 on 01/10 + XLS C2!
    const env03 = createControllableHospital();
    const ep03 = 'ep-r803-ord';
    env03.put('hospitals/hanga_roa/dailyRecords/2026-09-30', {
      date: '2026-09-30',
      lastUpdated: '2026-09-30T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R803',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep03,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env03.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R803',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep03,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
          evaluationScores: {
            cudyr: {
              category: 'C2',
              source: 'Eloísa · Gestión de Camas',
              recordedAt: '2026-10-01T20:15:00-05:00',
              recordedDate: '2026-10-01',
              author: 'Enf',
            },
          },
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const savedSup03 = await saveCudyrSupplement({
      hospital: env03.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env03.hospital.firestore.runTransaction(fn),
      actor,
      data: mkOctSupplement('11.111.111-1', 'Paciente R803', 'C2', '0301'),
    });
    const sup03Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup03.id}`;
    env03.put(sup03Path, {
      ...env03.docs.get(sup03Path)!.data,
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    // Materialize October FIRST, then September SECOND!
    const oct03 = await readMonthProjection(
      env03.hospital,
      { month: '2026-10', detail: 'control' },
      nowOct
    );
    const sep03 = await readMonthProjection(
      env03.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(oct03.days['2026-10-01'].categorized).toBe(1);
    // September MUST NOT steal 01/10's C2 cell!
    expect(sep03.days['2026-09-30'].categorized).toBe(0);

    // R8-04: September FIRST (claims 01/10 C2 before evaluationScores existed), then October has
    // `evaluationScores.cudyr` B1 at 20:15 + XLS C2 (XLS replacement clears recordedAt!) -> MUST flag identity_conflict!
    const env04 = createControllableHospital();
    const ep04 = 'ep-r804-b1c2';
    env04.put('hospitals/hanga_roa/dailyRecords/2026-09-30', {
      date: '2026-09-30',
      lastUpdated: '2026-09-30T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R804',
          rut: '12.121.212-2',
          documentType: 'RUT',
          clinicalEpisodeId: ep04,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env04.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T22:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R804',
          rut: '12.121.212-2',
          documentType: 'RUT',
          clinicalEpisodeId: ep04,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const savedSup04 = await saveCudyrSupplement({
      hospital: env04.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env04.hospital.firestore.runTransaction(fn),
      actor,
      data: mkOctSupplement('12.121.212-2', 'Paciente R804', 'C2', '0401'),
    });
    const sup04Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup04.id}`;
    env04.put(sup04Path, {
      ...env04.docs.get(sup04Path)!.data,
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    const sep04 = await readMonthProjection(
      env04.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(sep04.days['2026-09-30'].state).toBe('conforme');
    expect(sep04.days['2026-09-30'].categorized).toBe(1);
    // Now add evening B1 (20:15) to 01/10 before materializing October!
    env04.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-06T19:15:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R804',
          rut: '12.121.212-2',
          documentType: 'RUT',
          clinicalEpisodeId: ep04,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
          evaluationScores: {
            cudyr: {
              category: 'B1',
              source: 'Eloísa · Gestión de Camas',
              recordedAt: '2026-10-01T20:15:00-05:00',
              recordedDate: '2026-10-01',
              author: 'Enf',
            },
          },
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const oct04 = await readMonthProjection(
      env04.hospital,
      { month: '2026-10', detail: 'control' },
      nowOct
    );
    expect(oct04.days['2026-10-01'].state).toBe('pending');
    expect(oct04.days['2026-10-01'].reason).toBe('identity_conflict');

    // R8-05: Capture received after close with missing observation before materialization MUST NOT freeze conforme;
    // restoring observation + `onlyMutable` invalidation MUST converge to 1 categorized and readIncomplete: false!
    const env05 = createControllableHospital();
    const ep05 = 'ep-r805-obs';
    seedDay(env05, '2026-10-01', ep05, 'C2', '2026-10-04T18:00:00.000Z');
    const savedObs05 = env05.docs.get('hospitals/hanga_roa/cudyrHistory/obs-2026-10-01')!.data;
    env05.del('hospitals/hanga_roa/cudyrHistory/obs-2026-10-01');
    const missing05 = await readMonthProjection(
      env05.hospital,
      { month: '2026-10', detail: 'control' },
      nowOct
    );
    expect(missing05.days['2026-10-01'].state).not.toBe('conforme');
    // Restore observation and apply ordinary `onlyMutable: true` invalidation!
    env05.put('hospitals/hanga_roa/cudyrHistory/obs-2026-10-01', savedObs05);
    await env05.hospital.firestore.runTransaction(async (tx: unknown) => {
      const monthMap = await readMonthIndicesForDatesInTx(tx, env05.hospital, ['2026-10-01']);
      applyDirtyMarksToMonthsInTx(tx, monthMap, {
        dates: ['2026-10-01'],
        kind: 'cudyr-history',
        operationId: 'op-r805-restore',
        onlyMutable: true,
      });
    });
    const restored05 = await readMonthProjection(
      env05.hospital,
      { month: '2026-10', detail: 'full' },
      nowOct
    );
    expect(restored05.readIncomplete).toBe(false);
    expect(restored05.days['2026-10-01'].categorized).toBe(1);
    expect(restored05.evidence.observations).toHaveLength(1);

    // R8-06a: Two consecutive discharge corrections with rev-1 audit deleted BEFORE materialization!
    const env06a = createControllableHospital();
    const ep06a = 'ep-r806-chain';
    seedDay(env06a, '2026-10-01', ep06a, 'C2', '2026-10-04T18:00:00.000Z');
    await saveDischargeCorrection({
      hospital: env06a.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env06a.hospital.firestore.runTransaction(fn),
      actor,
      data: {
        kind: 'correct-discharge',
        schemaVersion: 1,
        confirmed: true,
        clinicalEpisodeId: ep06a,
        authorityDate: '2026-10-01',
        actualDischarge: { date: '2026-10-02', time: '14:00', timeZone: 'Pacific/Easter' },
        reason: 'Primera corrección rev 1 para cadena R8-06.',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000080601',
      },
    });
    await saveDischargeCorrection({
      hospital: env06a.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env06a.hospital.firestore.runTransaction(fn),
      actor,
      data: {
        kind: 'correct-discharge',
        schemaVersion: 1,
        confirmed: true,
        clinicalEpisodeId: ep06a,
        authorityDate: '2026-10-01',
        actualDischarge: { date: '2026-10-02', time: '16:00', timeZone: 'Pacific/Easter' },
        reason: 'Segunda corrección rev 2 para cadena R8-06.',
        expectedRevision: 1,
        operationId: '00000000-0000-4000-8000-000000080602',
      },
    });
    // Delete rev-1 audit BEFORE materialization!
    for (const [k, v] of [...env06a.docs.entries()]) {
      if (k.includes('/cudyrDischargeAudit/') && v.data.revision === 1) env06a.del(k);
    }
    const res06a = await readMonthProjection(
      env06a.hospital,
      { month: '2026-10', detail: 'full' },
      nowOct
    );
    expect(res06a.days['2026-10-01'].state).not.toBe('conforme');
    expect(res06a.readIncomplete).toBe(true);

    // R8-06b: Correction at 14:00 whose audit declares 16:00 BEFORE materialization MUST fail closed!
    const env06b = createControllableHospital();
    const ep06b = 'ep-r806-mismatch';
    seedDay(env06b, '2026-10-01', ep06b, 'C2', '2026-10-04T18:00:00.000Z');
    await saveDischargeCorrection({
      hospital: env06b.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env06b.hospital.firestore.runTransaction(fn),
      actor,
      data: {
        kind: 'correct-discharge',
        schemaVersion: 1,
        confirmed: true,
        clinicalEpisodeId: ep06b,
        authorityDate: '2026-10-01',
        actualDischarge: { date: '2026-10-02', time: '14:00', timeZone: 'Pacific/Easter' },
        reason: 'Corrección 14:00 para prueba de desacuerdo R8-06.',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000080603',
      },
    });
    for (const [k, v] of [...env06b.docs.entries()]) {
      if (k.includes('/cudyrDischargeAudit/')) {
        env06b.put(k, {
          ...v.data,
          actualDischarge: { date: '2026-10-02', time: '16:00', timeZone: 'Pacific/Easter' },
        });
      }
    }
    const res06b = await readMonthProjection(
      env06b.hospital,
      { month: '2026-10', detail: 'full' },
      nowOct
    );
    expect(res06b.days['2026-10-01'].state).not.toBe('conforme');
    expect(res06b.readIncomplete).toBe(true);

    // R8-11: Tampered Policy v2 report bytes MUST NOT be marked `conforme / needsEloisa: false` by `readRecoveryPlan`!
    const env11 = createControllableHospital();
    const v2Payload11 = {
      schemaVersion: 1,
      from: '2026-09-01',
      to: '2026-09-30',
      generatedAt: '2026-10-02T18:00:00.000Z',
      rows: [],
      coverage: [],
      observations: [],
      captures: [],
      corrections: [],
      dischargeAudit: [],
      issues: [],
    };
    const sv11 = await sourceVersion(env11.hospital, '2026-09');
    const ver11 = createHash('sha256')
      .update(JSON.stringify([sv11, v2Payload11]))
      .digest('hex');
    env11.put('hospitals/hanga_roa/cudyrOfficialReports/2026-09', {
      schemaVersion: 1,
      policyVersion: 2,
      month: '2026-09',
      version: ver11,
      sourceVersion: sv11,
      savedAt: '2026-10-02T18:00:00.000Z',
      encoding: 'gzip-base64',
      // Tampered payload bytes while preserving version & sourceVersion!
      report: gzipSync(
        Buffer.from(JSON.stringify({ ...v2Payload11, issues: ['tampered'] }), 'utf8')
      ).toString('base64'),
    });
    const plan11 = await readRecoveryPlan(env11.hospital, { month: '2026-09' }, nowOct);
    expect(plan11.days['2026-09-01'].state).toBe('unmaterialized');
    expect(plan11.days['2026-09-01'].state).not.toBe('conforme');

    // R8-12: Valid gzip JSON with malformed `payload.rows: {}` self-heals mutable and fails `data-loss` on conforme!
    const badShapePacked = gzipSync(
      Buffer.from(JSON.stringify({ rows: {}, coverage: {}, archive: {} }), 'utf8')
    );
    // Mutable day (2026-10-01 in env04 is `pending` / identity_conflict!)
    const mutPath12 = `hospitals/hanga_roa/cudyrMonths/2026-10/days/2026-10-01_r${oct04.days['2026-10-01'].revision}`;
    const mutDoc12 = env04.docs.get(mutPath12)!.data;
    env04.put(mutPath12, { ...mutDoc12, payload: badShapePacked });
    const healed12 = await readMonthProjection(
      env04.hospital,
      { month: '2026-10', detail: 'control' },
      nowOct
    );
    expect(healed12.days['2026-10-01'].revision).toBeGreaterThan(oct04.days['2026-10-01'].revision);

    // Conforme day (2026-09-30 in env04 is `conforme`!)
    const confPath12 = `hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-30_r${sep04.days['2026-09-30'].revision}`;
    const confDoc12 = env04.docs.get(confPath12)!.data;
    env04.put(confPath12, { ...confDoc12, payload: badShapePacked });
    await expect(
      readMonthProjection(env04.hospital, { month: '2026-09', detail: 'control' }, nowOct)
    ).rejects.toMatchObject({ code: 'data-loss' });
  });

  it('closes empty-conforme TOCTOU (R9-01), blocked-bed first-night (R9-02), captureContexts continuity (R9-03), Pass-B D+1 evals (R9-04), and frozen next-month XLS claims (R9-05)', async () => {
    const actor = { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' };
    const mkOctSup = (
      rut: string,
      name: string,
      sourceDate: string,
      cat: string,
      opSuffix: string
    ) => {
      const base = supplementRequest();
      base.report.patients[0] = {
        ...base.report.patients[0],
        patientName: name,
        document: rut,
        days: base.report.patients[0].days.map(d =>
          d.sourceDate === sourceDate
            ? { ...d, originalValue: cat, category: cat, state: 'category' as const }
            : { ...d, originalValue: '', category: null, state: 'blank' as const }
        ),
      };
      base.file.base64 = supplementBytes(base.report);
      return {
        ...base,
        operationId: `00000000-0000-4000-8000-00000009${opSuffix}`,
        capture: {
          source: 'extension_monthly_report' as const,
          observedAt: '2026-10-05T18:00:00Z',
        },
      };
    };

    // R9-01: Empty conforme D01 edited mid-prepare via setBeforeNextTx to add 17:15 discharge!
    const env01 = createControllableHospital();
    const ep01 = 'ep-r901-toctou';
    env01.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      date: '2026-08-01',
      lastUpdated: '2026-08-01T23:00:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    env01.put('hospitals/hanga_roa/dailyRecords/2026-08-02', {
      date: '2026-08-02',
      lastUpdated: '2026-08-02T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R901',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep01,
          bedMode: 'Cama',
          admissionDate: '2026-07-30',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const nowAug = new Date('2026-09-05T19:00:00.000Z');
    const init01 = await readMonthProjection(
      env01.hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    expect(init01.days['2026-08-01'].state).toBe('conforme');
    expect(init01.days['2026-08-02'].state).toBe('pending');
    // Restore capture+obs on D02, and inject 17:15 discharge on empty-conforme D01 AFTER metadata poll!
    env01.put('hospitals/hanga_roa/cudyrHistory/obs-r901-02', {
      schemaVersion: 1,
      id: 'obs-r901-02',
      eventKey: 'ev-r901-02',
      censusDate: '2026-08-02',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-08-04T18:00:00.000Z',
      lastVerifiedAt: '2026-08-04T18:00:00.000Z',
      firstCapturedBy: 'n@example.com',
      firstCaptureRunId: 'run-r901',
      lastVerifiedRunId: 'run-r901',
      captureCensusDate: '2026-08-02',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: ep01,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r901-02',
        category: 'C2',
        recordedAt: '2026-08-03T01:00:00-06:00',
        author: 'Enf',
      },
    });
    env01.put('hospitals/hanga_roa/cudyrCaptures/cap-r901-02', {
      schemaVersion: 1,
      id: 'cap-r901-02',
      censusDate: '2026-08-02',
      observationIds: ['obs-r901-02'],
      receivedAt: '2026-08-04T18:00:00.000Z',
      receivedBy: 'n@example.com',
      verifiedRunId: 'run-r901',
      captureContexts: [],
      capture: {
        id: 'cg-r901-02',
        clinicalEpisodeId: ep01,
        sourceRunId: 'run-r901',
        observedAt: '2026-08-04T18:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 1,
      },
    });
    await env01.hospital.firestore.runTransaction(async (tx: unknown) => {
      const mMap = await readMonthIndicesForDatesInTx(tx, env01.hospital, ['2026-08-02']);
      applyDirtyMarksToMonthsInTx(tx, mMap, {
        dates: ['2026-08-02'],
        kind: 'cudyr-history',
        operationId: 'op-r901',
        onlyMutable: true,
      });
    });
    env01.setBeforeNextTx(async () => {
      env01.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
        date: '2026-08-01',
        lastUpdated: '2026-09-05T19:30:00.000Z',
        beds: {},
        discharges: [
          {
            id: 'dis-r901-01',
            bedId: 'R1',
            bedName: 'R1',
            patientName: 'Paciente R901',
            rut: '11.111.111-1',
            time: '17:15',
            movementDate: '2026-08-01',
            clinicalEpisodeId: ep01,
          },
        ],
        transfers: [],
        cma: [],
      });
    });
    const inc01 = await readMonthProjection(
      env01.hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    const clean01 = await readMonthProjection(
      env01.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    expect(inc01.days['2026-08-02'].eligible).toBe(0);
    expect(inc01.days['2026-08-02'].categorized).toBe(0);
    expect(clean01.days['2026-08-02'].eligible).toBe(0);

    // R9-02: First-night recovery MUST NOT turn a blocked-bed `por_revisar` anchor into `elegible`!
    const env02 = createControllableHospital();
    const ep02 = 'ep-r902-blocked';
    const nowOct = new Date('2026-10-06T19:00:00.000Z');
    const savedSup02 = await saveCudyrSupplement({
      hospital: env02.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env02.hospital.firestore.runTransaction(fn),
      actor,
      data: mkOctSup('33.333.333-3', 'Paciente R902', '2026-10-02', 'C2', '0201'),
    });
    const sup02Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup02.id}`;
    env02.put(sup02Path, {
      ...env02.docs.get(sup02Path)!.data,
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    env02.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T23:00:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    env02.put('hospitals/hanga_roa/dailyRecords/2026-10-02', {
      date: '2026-10-02',
      lastUpdated: '2026-10-02T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R902',
          rut: '33.333.333-3',
          documentType: 'RUT',
          clinicalEpisodeId: ep02,
          bedMode: 'Cama',
          isBlocked: true,
          admissionDate: '2026-10-01',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    await readMonthProjection(env02.hospital, { month: '2026-10', detail: 'control' }, nowOct);
    // Touch ONLY lastUpdated of 2026-10-01!
    env02.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-06T19:20:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    const inc02 = await readMonthProjection(
      env02.hospital,
      { month: '2026-10', detail: 'control' },
      nowOct
    );
    const clean02 = await readMonthProjection(
      env02.cloneCleanSources().hospital,
      { month: '2026-10', detail: 'control' },
      nowOct
    );
    expect(inc02.days['2026-10-01'].eligible).toBe(clean02.days['2026-10-01'].eligible);
    expect(inc02.days['2026-10-01'].eligible).toBe(0);
    expect(inc02.days['2026-10-01'].state).toBe('pending');

    // R9-03: Historical discharge recorded ONLY in `captureContexts` MUST NOT vanish on dirty D02!
    const env03 = createControllableHospital();
    const ep03 = 'ep-r903-archmove';
    seedDay(env03, '2026-08-01', ep03, 'C2', '2026-08-04T18:00:00.000Z');
    seedDay(env03, '2026-08-03', ep03, 'C2', '2026-08-05T18:00:00.000Z');
    // Inject 17:15 discharge ONLY inside captureContexts of 2026-08-01's capture!
    const cap03Path = 'hospitals/hanga_roa/cudyrCaptures/cap-2026-08-01';
    env03.put(cap03Path, {
      ...env03.docs.get(cap03Path)!.data,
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
    const init03 = await readMonthProjection(
      env03.hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    expect(init03.days['2026-08-02'].eligible).toBe(0);
    // Mark D02 dirty and re-materialize!
    const idx03 = env03.docs.get('hospitals/hanga_roa/cudyrMonths/2026-08')!.data as {
      days: Record<string, Record<string, unknown>>;
    };
    idx03.days['2026-08-02'].dirty = {
      kind: 'manual',
      operationId: 'op-r903',
      at: nowAug.toISOString(),
    };
    const inc03 = await readMonthProjection(
      env03.hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    const clean03 = await readMonthProjection(
      env03.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    expect(inc03.days['2026-08-02'].eligible).toBe(0);
    expect(clean03.days['2026-08-02'].eligible).toBe(0);

    // R9-04: Pass B promoting 30/09 MUST project timed official `evaluationScores.cudyr` from 01/10!
    const env04 = createControllableHospital();
    const epA04 = 'ep-r904-a';
    const epB04 = 'ep-r904-b';
    const epC04 = 'ep-r904-c';
    const savedSup04 = await saveCudyrSupplement({
      hospital: env04.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env04.hospital.firestore.runTransaction(fn),
      actor,
      data: mkOctSup('11.111.111-1', 'Paciente R904A', '2026-10-01', 'C2', '0401'),
    });
    const sup04Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup04.id}`;
    env04.put(sup04Path, {
      ...env04.docs.get(sup04Path)!.data,
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    env04.put('hospitals/hanga_roa/dailyRecords/2026-09-28', {
      date: '2026-09-28',
      lastUpdated: '2026-09-28T23:00:00.000Z',
      beds: {
        R2: {
          bedId: 'R2',
          patientName: 'Paciente R904C',
          rut: '33.333.333-3',
          documentType: 'RUT',
          clinicalEpisodeId: epC04,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env04.put('hospitals/hanga_roa/dailyRecords/2026-09-30', {
      date: '2026-09-30',
      lastUpdated: '2026-09-30T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R904A',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: epA04,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
        R2: {
          bedId: 'R2',
          patientName: 'Paciente R904B',
          rut: '22.222.222-2',
          documentType: 'RUT',
          clinicalEpisodeId: epB04,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env04.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R904A',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: epA04,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
          evaluationScores: {
            cudyr: {
              category: 'C2',
              source: 'Eloísa · Gestión de Camas',
              recordedAt: '2026-10-01T20:15:00-05:00',
              recordedDate: '2026-10-01',
              author: 'Enf',
            },
          },
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    await readMonthProjection(env04.hospital, { month: '2026-09', detail: 'control' }, nowOct);
    // Add discharge of epB04 on 28/09 -> Pass B promotes 30/09 (mutable) and reads 01/10!
    env04.put('hospitals/hanga_roa/dailyRecords/2026-09-28', {
      date: '2026-09-28',
      lastUpdated: '2026-10-06T19:10:00.000Z',
      beds: {
        R2: {
          bedId: 'R2',
          patientName: 'Paciente R904C',
          rut: '33.333.333-3',
          documentType: 'RUT',
          clinicalEpisodeId: epC04,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [
        {
          id: 'dis-r904-b',
          bedId: 'R2',
          bedName: 'R2',
          patientName: 'Paciente R904B',
          rut: '22.222.222-2',
          time: '17:15',
          movementDate: '2026-09-28',
          clinicalEpisodeId: epB04,
        },
      ],
      transfers: [],
      cma: [],
    });
    const inc04 = await readMonthProjection(
      env04.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    const clean04 = await readMonthProjection(
      env04.cloneCleanSources().hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(inc04.days['2026-09-30'].categorized).toBe(0);
    expect(clean04.days['2026-09-30'].categorized).toBe(0);

    // R9-05: Materialize Oct FIRST (2026-10-01 freezes conforme claiming XLS C2), delete evaluationScores
    // from live dailyRecords/2026-10-01, then materialize Sep -> Sep MUST NOT double-claim XLS C2!
    const env05 = createControllableHospital();
    const ep05 = 'ep-r905-claim';
    const savedSup05 = await saveCudyrSupplement({
      hospital: env05.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env05.hospital.firestore.runTransaction(fn),
      actor,
      data: mkOctSup('14.141.414-4', 'Paciente R905', '2026-10-01', 'C2', '0501'),
    });
    const sup05Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup05.id}`;
    env05.put(sup05Path, {
      ...env05.docs.get(sup05Path)!.data,
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    env05.put('hospitals/hanga_roa/dailyRecords/2026-09-30', {
      date: '2026-09-30',
      lastUpdated: '2026-09-30T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R905',
          rut: '14.141.414-4',
          documentType: 'RUT',
          clinicalEpisodeId: ep05,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env05.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R905',
          rut: '14.141.414-4',
          documentType: 'RUT',
          clinicalEpisodeId: ep05,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
          evaluationScores: {
            cudyr: {
              category: 'C2',
              source: 'Eloísa · Gestión de Camas',
              recordedAt: '2026-10-01T20:15:00-05:00',
              recordedDate: '2026-10-01',
              author: 'Enf',
            },
          },
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const oct05 = await readMonthProjection(
      env05.hospital,
      { month: '2026-10', detail: 'control' },
      nowOct
    );
    expect(oct05.days['2026-10-01'].state).toBe('conforme');
    expect(oct05.days['2026-10-01'].categorized).toBe(1);
    // Delete evaluationScores from live dailyRecords/2026-10-01!
    env05.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-06T19:15:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R905',
          rut: '14.141.414-4',
          documentType: 'RUT',
          clinicalEpisodeId: ep05,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const sep05 = await readMonthProjection(
      env05.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(sep05.days['2026-09-30'].categorized).toBe(0);
  });

  it('allows legitimate cross-day 01:00 captures (R9-06), blocks missing D+1 capture obs (R9-07) & foreign-episode obs (R9-08), catches discharge rollback (R9-09), recomputes approval counts (R9-10), verifies approval audit doc (R9-14), and rejects null rows in gzip (R9-16)', async () => {
    const actor = { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' };
    const nowSep = new Date('2026-09-05T19:00:00.000Z');
    const nowOct = new Date('2026-10-05T19:00:00.000Z');

    // R9-06 + R9-07: Capture on 01/09 containing BOTH 01:00 (owned by 31/08) and 23:00 (owned by 01/09)!
    const env06 = createControllableHospital();
    const ep06 = 'ep-r906-midnight';
    for (const d of ['2026-08-31', '2026-09-01']) {
      env06.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
        date: d,
        lastUpdated: `${d}T23:00:00.000Z`,
        beds: {
          R1: {
            bedId: 'R1',
            patientName: 'Paciente R906',
            rut: '11.111.111-1',
            documentType: 'RUT',
            clinicalEpisodeId: ep06,
            bedMode: 'Cama',
            admissionDate: '2026-08-25',
            admissionTime: '08:00',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
    }
    const obsAug31 = {
      schemaVersion: 1,
      id: 'obs-r906-aug31',
      eventKey: 'ev-r906-aug31',
      censusDate: '2026-08-31',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-09-03T18:00:00.000Z',
      lastVerifiedAt: '2026-09-03T18:00:00.000Z',
      firstCapturedBy: 'n@example.com',
      firstCaptureRunId: 'run-r906',
      lastVerifiedRunId: 'run-r906',
      captureCensusDate: '2026-09-01',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: ep06,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r906-aug31',
        category: 'C2',
        recordedAt: '2026-09-01T01:00:00-06:00',
        author: 'Enf',
      },
    };
    env06.put('hospitals/hanga_roa/cudyrHistory/obs-r906-aug31', obsAug31);
    env06.put('hospitals/hanga_roa/cudyrHistory/obs-r906-sep01', {
      ...obsAug31,
      id: 'obs-r906-sep01',
      eventKey: 'ev-r906-sep01',
      censusDate: '2026-09-01',
      evaluation: {
        ...obsAug31.evaluation,
        sourceEvaluationId: 'src-r906-sep01',
        recordedAt: '2026-09-01T23:00:00-06:00',
      },
    });
    env06.put('hospitals/hanga_roa/cudyrCaptures/cap-r906-sep01', {
      schemaVersion: 1,
      id: 'cap-r906-sep01',
      censusDate: '2026-09-01',
      observationIds: ['obs-r906-aug31', 'obs-r906-sep01'],
      receivedAt: '2026-09-03T18:00:00.000Z',
      receivedBy: 'n@example.com',
      verifiedRunId: 'run-r906',
      captureContexts: [],
      capture: {
        id: 'cg-r906-sep01',
        clinicalEpisodeId: ep06,
        sourceRunId: 'run-r906',
        observedAt: '2026-09-03T18:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 2,
      },
    });
    // R9-06: Legitimate cross-month capture MUST allow 2026-09-01 to close conforme 1/1!
    const sep06 = await readMonthProjection(
      env06.hospital,
      { month: '2026-09', detail: 'full' },
      nowSep
    );
    expect(sep06.days['2026-09-01'].state).toBe('conforme');
    expect(sep06.days['2026-09-01'].categorized).toBe(1);
    expect(sep06.readIncomplete).toBe(false);

    // R9-07: Delete obs-r906-aug31 BEFORE materializing August -> 31/08 MUST NOT freeze conforme!
    env06.del('hospitals/hanga_roa/cudyrHistory/obs-r906-aug31');
    const aug07Missing = await readMonthProjection(
      env06.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    expect(aug07Missing.days['2026-08-31'].state).not.toBe('conforme');
    // Restore obs-r906-aug31 + `onlyMutable: true` -> MUST recover to 1/1 conforme!
    env06.put('hospitals/hanga_roa/cudyrHistory/obs-r906-aug31', obsAug31);
    await env06.hospital.firestore.runTransaction(async (tx: unknown) => {
      const mMap = await readMonthIndicesForDatesInTx(tx, env06.hospital, ['2026-08-31']);
      applyDirtyMarksToMonthsInTx(tx, mMap, {
        dates: ['2026-08-31'],
        kind: 'cudyr-history',
        operationId: 'op-r907-restore',
        onlyMutable: true,
      });
    });
    const aug07Restored = await readMonthProjection(
      env06.hospital,
      { month: '2026-08', detail: 'full' },
      nowSep
    );
    expect(aug07Restored.days['2026-08-31'].state).toBe('conforme');
    expect(aug07Restored.days['2026-08-31'].categorized).toBe(1);
    expect(aug07Restored.readIncomplete).toBe(false);

    // R9-08: Capture referencing observation of ANOTHER episode MUST block conforme & full audit!
    const env08 = createControllableHospital();
    seedDay(env08, '2026-08-01', 'ep-r908-a', 'C2', '2026-08-04T18:00:00.000Z');
    seedDay(env08, '2026-08-02', 'ep-r908-b', 'C2', '2026-08-04T18:00:00.000Z');
    env08.del('hospitals/hanga_roa/cudyrHistory/obs-2026-08-01');
    const cap08aPath = 'hospitals/hanga_roa/cudyrCaptures/cap-2026-08-01';
    env08.put(cap08aPath, {
      ...env08.docs.get(cap08aPath)!.data,
      observationIds: ['obs-2026-08-02'],
    });
    const res08 = await readMonthProjection(
      env08.hospital,
      { month: '2026-08', detail: 'full' },
      nowSep
    );
    expect(res08.days['2026-08-01'].state).not.toBe('conforme');
    expect(res08.readIncomplete).toBe(true);

    // R9-09: Silent rollback of discharge correction from rev 2 back to rev 1 while rev 2 audit exists!
    const env09 = createControllableHospital();
    const ep09 = 'ep-r909-rollback';
    seedDay(env09, '2026-08-01', ep09, 'C2', '2026-08-04T18:00:00.000Z');
    seedDay(env09, '2026-08-02', ep09, 'C2', '2026-08-04T18:00:00.000Z');
    const r909c1 = await saveDischargeCorrection({
      hospital: env09.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env09.hospital.firestore.runTransaction(fn),
      actor,
      data: {
        kind: 'correct-discharge',
        schemaVersion: 1,
        confirmed: true,
        clinicalEpisodeId: ep09,
        authorityDate: '2026-08-01',
        actualDischarge: { date: '2026-08-03', time: '14:00', timeZone: 'Pacific/Easter' },
        reason: 'Primera corrección rev 1 R9-09.',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000090901',
      },
    });
    await saveDischargeCorrection({
      hospital: env09.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env09.hospital.firestore.runTransaction(fn),
      actor,
      data: {
        kind: 'correct-discharge',
        schemaVersion: 1,
        confirmed: true,
        clinicalEpisodeId: ep09,
        authorityDate: '2026-08-01',
        actualDischarge: { date: '2026-08-01', time: '17:15', timeZone: 'Pacific/Easter' },
        reason: 'Segunda corrección rev 2 R9-09.',
        expectedRevision: 1,
        operationId: '00000000-0000-4000-8000-000000090902',
      },
    });
    // Roll back ONLY the correction doc to rev 1 while keeping BOTH audit docs!
    const corrKey09 = [...env09.docs.keys()].find(k => k.includes('/cudyrDischargeCorrections/'))!;
    env09.put(corrKey09, r909c1.correction as Record<string, unknown>);
    const res09 = await readMonthProjection(
      env09.hospital,
      { month: '2026-08', detail: 'full' },
      nowSep
    );
    expect(res09.days['2026-08-02'].state).not.toBe('conforme');
    expect(res09.readIncomplete).toBe(true);

    // R9-10: Tampering `index.days[date].approvable=true` and `categorized=8` MUST be rejected at approval!
    const env10 = createControllableHospital();
    seedDay(env10, '2026-08-01', 'ep-r910-idx', 'C2', '2026-08-04T18:00:00.000Z');
    for (let day = 2; day <= 31; day += 1) {
      const d = `2026-08-${String(day).padStart(2, '0')}`;
      env10.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
        date: d,
        lastUpdated: `${d}T23:00:00.000Z`,
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
    }
    env10.del('hospitals/hanga_roa/cudyrCaptures/cap-2026-08-01');
    env10.del('hospitals/hanga_roa/cudyrHistory/obs-2026-08-01');
    const init10 = await readMonthProjection(
      env10.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    expect(init10.days['2026-08-01'].approvable).toBe(false);
    expect(init10.days['2026-08-02'].approvable).toBe(true);
    // Tamper ONLY index metadata on 2026-08-01!
    const idx10Path = 'hospitals/hanga_roa/cudyrMonths/2026-08';
    const idx10 = env10.docs.get(idx10Path)!.data as {
      days: Record<string, Record<string, unknown>>;
    };
    idx10.days['2026-08-01'].approvable = true;
    idx10.days['2026-08-01'].categorized = 8;
    env10.put(idx10Path, idx10 as unknown as Record<string, unknown>);
    const approvalDays10 = Object.values(
      init10.days as Record<string, { date: string; revision: number; fingerprint: string }>
    )
      .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint }))
      .sort((a, b) => a.date.localeCompare(b.date));
    await expect(
      saveCudyrCensusApproval({
        hospital: env10.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env10.hospital.firestore.runTransaction(fn),
        actor: { uid: 'admin-1', email: 'a@example.com', name: 'Admin', role: 'admin' },
        data: {
          schemaVersion: 1,
          action: 'approve_census',
          confirmed: true,
          policyVersion: 3,
          month: '2026-08',
          expectedRevision: 0,
          operationId: '00000000-0000-4000-8000-000000091001',
          reason: 'Intento de aprobación con índice manipulado R9-10.',
          days: approvalDays10,
        },
      })
    ).rejects.toMatchObject({ code: 'data-loss' });

    // R9-14: Deleting `cudyrVerifiedContexts/{month}/revisions/{approvalId}` MUST fail full read AND remove Oficial from indicator!
    const env14 = createControllableHospital();
    seedDay(env14, '2026-09-01', 'ep-r914-audit', 'C2', '2026-09-04T18:00:00.000Z');
    for (let day = 2; day <= 30; day += 1) {
      const d = `2026-09-${String(day).padStart(2, '0')}`;
      env14.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
        date: d,
        lastUpdated: `${d}T23:00:00.000Z`,
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
    }
    const init14 = await readMonthProjection(
      env14.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    const approvalDays14 = Object.values(
      init14.days as Record<string, { date: string; revision: number; fingerprint: string }>
    )
      .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint }))
      .sort((a, b) => a.date.localeCompare(b.date));
    // Also verify R9-10 subcase B: tampering `categorized=8` on an already-approvable day fails `data-loss`!
    const idx14Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
    const idx14Orig = env14.docs.get(idx14Path)!.data as {
      days: Record<string, Record<string, unknown>>;
    };
    env14.put(idx14Path, {
      ...idx14Orig,
      days: {
        ...idx14Orig.days,
        '2026-09-01': { ...idx14Orig.days['2026-09-01'], categorized: 8 },
      },
    });
    await expect(
      saveCudyrCensusApproval({
        hospital: env14.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env14.hospital.firestore.runTransaction(fn),
        actor: { uid: 'admin-1', email: 'a@example.com', name: 'Admin', role: 'admin' },
        data: {
          schemaVersion: 1,
          action: 'approve_census',
          confirmed: true,
          policyVersion: 3,
          month: '2026-09',
          expectedRevision: 0,
          operationId: '00000000-0000-4000-8000-000000091002',
          reason: 'Intento de aprobación con conteo inflado R9-10.',
          days: approvalDays14,
        },
      })
    ).rejects.toMatchObject({ code: 'data-loss' });
    env14.put(idx14Path, idx14Orig as unknown as Record<string, unknown>);
    // Now run genuine valid approval for R9-14!
    await saveCudyrCensusApproval({
      hospital: env14.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env14.hospital.firestore.runTransaction(fn),
      actor: { uid: 'admin-1', email: 'a@example.com', name: 'Admin', role: 'admin' },
      data: {
        schemaVersion: 1,
        action: 'approve_census',
        confirmed: true,
        policyVersion: 3,
        month: '2026-09',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000091401',
        reason: 'Cierre oficial válido para prueba R9-14.',
        days: approvalDays14,
      },
    });
    const revAuditKey14 = [...env14.docs.keys()].find(k =>
      k.includes('/cudyrVerifiedContexts/2026-09/revisions/')
    )!;
    expect(revAuditKey14).toBeTruthy();
    env14.del(revAuditKey14);
    const full14 = await readMonthProjection(
      env14.hospital,
      { month: '2026-09', detail: 'full' },
      nowOct
    );
    expect(full14.readIncomplete).toBe(true);
    const ind14 = await readIndicatorSummary(env14.hospital, { throughMonth: '2026-09' }, nowOct);
    expect(ind14.months['2026-09'].quality).not.toBe('Oficial');

    // R9-16: `[null]` inside valid gzip `payload.rows` self-heals mutable and fails `data-loss` on conforme!
    const nullRowsPacked = gzipSync(
      Buffer.from(JSON.stringify({ rows: [null], coverage: {}, archive: {} }), 'utf8')
    );
    const mutPath16 = `hospitals/hanga_roa/cudyrMonths/2026-08/days/2026-08-01_r${init10.days['2026-08-01'].revision}`;
    env10.put(mutPath16, { ...env10.docs.get(mutPath16)!.data, payload: nullRowsPacked });
    const healed16 = await readMonthProjection(
      env10.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    expect(healed16.days['2026-08-01'].revision).toBeGreaterThan(
      init10.days['2026-08-01'].revision
    );

    const confPath16 = `hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-01_r${init14.days['2026-09-01'].revision}`;
    env14.put(confPath16, { ...env14.docs.get(confPath16)!.data, payload: nullRowsPacked });
    await expect(
      readMonthProjection(env14.hospital, { month: '2026-09', detail: 'control' }, nowOct)
    ).rejects.toMatchObject({ code: 'data-loss' });
  });

  it('guards all window dates in tx (R10-01), falls through stale v2 to v3 (R10-02), blocks reviewed_documentary double claim (R10-03), loads monthTo+1 live (R10-04), and projects nextDayObs captureContexts movements (R10-05)', async () => {
    const actor = { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' };
    const nowAug = new Date('2026-09-05T19:00:00.000Z');
    const nowOct = new Date('2026-10-06T19:00:00.000Z');
    const mkOctSup = (
      rut: string,
      name: string,
      sourceDate: string,
      cat: string,
      opSuffix: string
    ) => {
      const base = supplementRequest();
      base.report.patients[0] = {
        ...base.report.patients[0],
        patientName: name,
        document: rut,
        days: base.report.patients[0].days.map(d =>
          d.sourceDate === sourceDate
            ? { ...d, originalValue: cat, category: cat, state: 'category' as const }
            : { ...d, originalValue: '', category: null, state: 'blank' as const }
        ),
      };
      base.file.base64 = supplementBytes(base.report);
      return {
        ...base,
        operationId: `00000000-0000-4000-8000-00000010${opSuffix}`,
        capture: {
          source: 'extension_monthly_report' as const,
          observedAt: '2026-10-05T18:00:00Z',
        },
      };
    };

    // R10-01: D01 pending with epB, D02 pending with epA; inject 17:15 discharge of epA on D01 via setBeforeNextTx while materializing D02+D03!
    const env01 = createControllableHospital();
    const epA01 = 'ep-r1001-a';
    const epB01 = 'ep-r1001-b';
    env01.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      date: '2026-08-01',
      lastUpdated: '2026-08-01T23:00:00.000Z',
      beds: {
        R2: {
          bedId: 'R2',
          patientName: 'Paciente R1001B',
          rut: '22.222.222-2',
          documentType: 'RUT',
          clinicalEpisodeId: epB01,
          bedMode: 'Cama',
          admissionDate: '2026-07-30',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env01.put('hospitals/hanga_roa/dailyRecords/2026-08-02', {
      date: '2026-08-02',
      lastUpdated: '2026-08-02T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R1001A',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: epA01,
          bedMode: 'Cama',
          admissionDate: '2026-07-30',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    await readMonthProjection(env01.hospital, { month: '2026-08', detail: 'control' }, nowAug);
    // Give D02 capture+obs & mark D02 dirty; inject epA discharge on pending D01 via setBeforeNextTx!
    env01.put('hospitals/hanga_roa/cudyrHistory/obs-r1001-02', {
      schemaVersion: 1,
      id: 'obs-r1001-02',
      eventKey: 'ev-r1001-02',
      censusDate: '2026-08-02',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-08-04T18:00:00.000Z',
      lastVerifiedAt: '2026-08-04T18:00:00.000Z',
      firstCapturedBy: 'n@example.com',
      firstCaptureRunId: 'run-r1001',
      lastVerifiedRunId: 'run-r1001',
      captureCensusDate: '2026-08-02',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: epA01,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r1001-02',
        category: 'C2',
        recordedAt: '2026-08-03T01:00:00-06:00',
        author: 'Enf',
      },
    });
    env01.put('hospitals/hanga_roa/cudyrCaptures/cap-r1001-02', {
      schemaVersion: 1,
      id: 'cap-r1001-02',
      censusDate: '2026-08-02',
      observationIds: ['obs-r1001-02'],
      receivedAt: '2026-08-04T18:00:00.000Z',
      receivedBy: 'n@example.com',
      verifiedRunId: 'run-r1001',
      captureContexts: [],
      capture: {
        id: 'cg-r1001-02',
        clinicalEpisodeId: epA01,
        sourceRunId: 'run-r1001',
        observedAt: '2026-08-04T18:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 1,
      },
    });
    await env01.hospital.firestore.runTransaction(async (tx: unknown) => {
      const mMap = await readMonthIndicesForDatesInTx(tx, env01.hospital, ['2026-08-02']);
      applyDirtyMarksToMonthsInTx(tx, mMap, {
        dates: ['2026-08-02'],
        kind: 'cudyr-history',
        operationId: 'op-r1001',
        onlyMutable: true,
      });
    });
    env01.setBeforeNextTx(async () => {
      const d01Cur = env01.docs.get('hospitals/hanga_roa/dailyRecords/2026-08-01')!.data;
      env01.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
        ...d01Cur,
        lastUpdated: '2026-09-05T19:30:00.000Z',
        discharges: [
          {
            id: 'dis-r1001-a',
            bedId: 'R1',
            bedName: 'R1',
            patientName: 'Paciente R1001A',
            rut: '11.111.111-1',
            time: '17:15',
            movementDate: '2026-08-01',
            clinicalEpisodeId: epA01,
          },
        ],
      });
    });
    const inc01 = await readMonthProjection(
      env01.hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    const clean01 = await readMonthProjection(
      env01.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    expect(inc01.days['2026-08-02'].eligible).toBe(0);
    expect(clean01.days['2026-08-02'].eligible).toBe(0);

    // R10-02 + R10-03: Frozen Oct 01 v3 with XLS C2 + expired stale v2 doc + reviewed_documentary_context on Sep 30!
    const env02 = createControllableHospital();
    const ep02 = 'ep-r1002-xls';
    const savedSup02 = await saveCudyrSupplement({
      hospital: env02.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env02.hospital.firestore.runTransaction(fn),
      actor,
      data: mkOctSup('15.151.515-5', 'Paciente R1002', '2026-10-01', 'C2', '0201'),
    });
    const sup02Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup02.id}`;
    env02.put(sup02Path, {
      ...env02.docs.get(sup02Path)!.data,
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    env02.put('hospitals/hanga_roa/dailyRecords/2026-09-30', {
      date: '2026-09-30',
      lastUpdated: '2026-09-30T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R1002',
          rut: '15.151.515-5',
          documentType: 'RUT',
          clinicalEpisodeId: ep02,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env02.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R1002',
          rut: '15.151.515-5',
          documentType: 'RUT',
          clinicalEpisodeId: ep02,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
          evaluationScores: {
            cudyr: {
              category: 'C2',
              source: 'Eloísa · Gestión de Camas',
              recordedAt: '2026-10-01T20:15:00-05:00',
              recordedDate: '2026-10-01',
              author: 'Enf',
            },
          },
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    await readMonthProjection(env02.hospital, { month: '2026-10', detail: 'control' }, nowOct);
    // Remove evaluationScores from live 01/10 AND leave an expired stale Policy v2 doc on 2026-10!
    env02.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-06T19:10:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R1002',
          rut: '15.151.515-5',
          documentType: 'RUT',
          clinicalEpisodeId: ep02,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env02.put('hospitals/hanga_roa/cudyrOfficialReports/2026-10', {
      schemaVersion: 1,
      policyVersion: 2,
      month: '2026-10',
      version: 'stale-v2-ver',
      sourceVersion: 'expired-source-version',
      savedAt: '2026-10-02T18:00:00.000Z',
      encoding: 'gzip-base64',
      report: gzipSync(Buffer.from(JSON.stringify({ rows: [] }), 'utf8')).toString('base64'),
    });
    const sep02 = await readMonthProjection(
      env02.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(sep02.days['2026-09-30'].categorized).toBe(0);

    // R10-03: Now add `reviewed_documentary_context` for 30/09 pointing to same reportId & sourceRow=5!
    env02.put('hospitals/hanga_roa/cudyrVerifiedContexts/2026-09', {
      schemaVersion: 1,
      month: '2026-09',
      revision: 1,
      verification: 'reviewed_documentary_context',
      entries: [
        {
          id: 'rev-r1003',
          date: '2026-09-30',
          clinicalEpisodeId: ep02,
          document: '15.151.515-5',
          documentType: 'RUT',
          patientName: 'Paciente R1002',
          bedId: 'R1',
          bedName: 'R1',
          modality: 'hospitalizacion',
          group: 'media',
          admissionAt: '2026-09-25T08:00:00-05:00',
          basis: 'reviewed_report_cell',
          reportId: savedSup02.id,
          sourceRow: 5,
          evidenceHashes: [],
          reason: 'Intento de doble adjudicación R10-03',
        },
      ],
      reconstructedDays: [],
      files: [],
      reviewedBy: actor,
      updatedAt: '2026-10-06T19:20:00.000Z',
    });
    await env02.hospital.firestore.runTransaction(async (tx: unknown) => {
      const mMap = await readMonthIndicesForDatesInTx(tx, env02.hospital, ['2026-09-30']);
      applyDirtyMarksToMonthsInTx(tx, mMap, {
        dates: ['2026-09-30'],
        kind: 'verified-context',
        operationId: 'op-r1003',
        onlyMutable: false,
      });
    });
    const sep03 = await readMonthProjection(
      env02.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(sep03.days['2026-09-30'].state).toBe('pending');
    expect(sep03.days['2026-09-30'].categorized).toBe(0);

    // R10-04: A on 30/08 & 31/08, B pending on 30/08; dailyRecords/2026-09-01 discharges A dated 31/08 00:30!
    // Touching ONLY lastUpdated of 30/08 MUST preserve the 01/09 cross-month discharge!
    const env04 = createControllableHospital();
    const epA04 = 'ep-r1004-a';
    const epB04 = 'ep-r1004-b';
    const bedA04 = {
      bedId: 'R1',
      patientName: 'Paciente R1004A',
      rut: '11.111.111-1',
      documentType: 'RUT',
      clinicalEpisodeId: epA04,
      bedMode: 'Cama',
      admissionDate: '2026-08-25',
      admissionTime: '08:00',
    };
    const bedB04 = {
      bedId: 'R2',
      patientName: 'Paciente R1004B',
      rut: '22.222.222-2',
      documentType: 'RUT',
      clinicalEpisodeId: epB04,
      bedMode: 'Cama',
      admissionDate: '2026-08-25',
      admissionTime: '08:00',
    };
    env04.put('hospitals/hanga_roa/dailyRecords/2026-08-30', {
      date: '2026-08-30',
      lastUpdated: '2026-08-30T23:00:00.000Z',
      beds: { R1: bedA04, R2: bedB04 },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env04.put('hospitals/hanga_roa/dailyRecords/2026-08-31', {
      date: '2026-08-31',
      lastUpdated: '2026-08-31T23:00:00.000Z',
      beds: { R1: bedA04 },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env04.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
      date: '2026-09-01',
      lastUpdated: '2026-09-01T23:00:00.000Z',
      beds: {},
      discharges: [
        {
          id: 'dis-r1004-sep01',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente R1004A',
          rut: '11.111.111-1',
          time: '00:30',
          movementDate: '2026-08-31',
          clinicalEpisodeId: epA04,
        },
      ],
      transfers: [],
      cma: [],
    });
    const init04 = await readMonthProjection(
      env04.hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    expect(init04.days['2026-08-30'].eligible).toBe(1);
    expect(init04.days['2026-08-31'].state).toBe('conforme');
    // Touch ONLY lastUpdated of 30/08!
    env04.put('hospitals/hanga_roa/dailyRecords/2026-08-30', {
      date: '2026-08-30',
      lastUpdated: '2026-09-05T19:15:00.000Z',
      beds: { R1: bedA04, R2: bedB04 },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const inc04 = await readMonthProjection(
      env04.hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    const clean04 = await readMonthProjection(
      env04.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    expect(inc04.days['2026-08-30'].eligible).toBe(1);
    expect(clean04.days['2026-08-30'].eligible).toBe(1);

    // R10-05: Discharge 01/09 00:30 recorded ONLY in `obs-sep01.captureContexts` MUST exclude 31/08!
    const env05 = createControllableHospital();
    const ep05 = 'ep-r1005-obsctx';
    env05.put('hospitals/hanga_roa/dailyRecords/2026-08-31', {
      date: '2026-08-31',
      lastUpdated: '2026-08-31T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R1005',
          rut: '16.161.616-6',
          documentType: 'RUT',
          clinicalEpisodeId: ep05,
          bedMode: 'Cama',
          admissionDate: '2026-08-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env05.put('hospitals/hanga_roa/cudyrHistory/obs-r1005-sep01', {
      schemaVersion: 1,
      id: 'obs-r1005-sep01',
      eventKey: 'ev-r1005-sep01',
      censusDate: '2026-09-01',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-09-03T18:00:00.000Z',
      lastVerifiedAt: '2026-09-03T18:00:00.000Z',
      firstCapturedBy: 'n@example.com',
      firstCaptureRunId: 'run-r1005',
      lastVerifiedRunId: 'run-r1005',
      captureCensusDate: '2026-09-01',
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
      evaluation: {
        clinicalEpisodeId: ep05,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r1005-sep01',
        category: 'C2',
        recordedAt: '2026-09-01T23:00:00-06:00',
        author: 'Enf',
      },
    });
    const aug05 = await readMonthProjection(
      env05.hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    expect(aug05.days['2026-08-31'].eligible).toBe(0);
  });

  it('keeps D01 conforme when D02 adds 01:00 obs (R10-06), validates D+2 captures (R10-07), catches deleted correction & duplicate audit rev (R10-08), enforces date binding (R10-09), validates approval audit payload (R10-10), and detects/repairs dirty corrupt gzip on Read 1 (R10-16)', async () => {
    const actor = { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' };
    const nowSep = new Date('2026-09-05T19:00:00.000Z');
    const nowOct = new Date('2026-10-05T19:00:00.000Z');

    // R10-06: D01 conforme with 23:15 obs, D02 pending; D02 gains capture with BOTH new 01:00 obs (for D01) & 23:15 obs (for D02)!
    const env06 = createControllableHospital();
    const ep06 = 'ep-r1006-d02cap';
    seedDay(env06, '2026-08-01', ep06, 'C2', '2026-08-03T18:00:00.000Z');
    env06.put('hospitals/hanga_roa/dailyRecords/2026-08-02', {
      date: '2026-08-02',
      lastUpdated: '2026-08-02T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Concurrencia',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep06,
          bedMode: 'Cama',
          admissionDate: '2026-08-01',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    for (let day = 3; day <= 31; day += 1) {
      const d = `2026-08-${String(day).padStart(2, '0')}`;
      env06.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
        date: d,
        lastUpdated: `${d}T23:00:00.000Z`,
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
    }
    const init06 = await readMonthProjection(
      env06.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    expect(init06.days['2026-08-01'].state).toBe('conforme');
    expect(init06.days['2026-08-02'].state).toBe('pending');
    // Now add D02 capture containing a brand-new 01:00 obs owned by D01 AND a 23:15 obs owned by D02!
    env06.put('hospitals/hanga_roa/cudyrHistory/obs-r1006-0100', {
      schemaVersion: 1,
      id: 'obs-r1006-0100',
      eventKey: 'ev-r1006-0100',
      censusDate: '2026-08-01',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-08-04T18:00:00.000Z',
      lastVerifiedAt: '2026-08-04T18:00:00.000Z',
      firstCapturedBy: 'n@example.com',
      firstCaptureRunId: 'run-r1006',
      lastVerifiedRunId: 'run-r1006',
      captureCensusDate: '2026-08-02',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: ep06,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r1006-0100',
        category: 'C2',
        recordedAt: '2026-08-02T01:00:00-06:00',
        author: 'Enf',
      },
    });
    env06.put('hospitals/hanga_roa/cudyrHistory/obs-r1006-2315', {
      schemaVersion: 1,
      id: 'obs-r1006-2315',
      eventKey: 'ev-r1006-2315',
      censusDate: '2026-08-02',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-08-04T18:00:00.000Z',
      lastVerifiedAt: '2026-08-04T18:00:00.000Z',
      firstCapturedBy: 'n@example.com',
      firstCaptureRunId: 'run-r1006',
      lastVerifiedRunId: 'run-r1006',
      captureCensusDate: '2026-08-02',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: ep06,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r1006-2315',
        category: 'C2',
        recordedAt: '2026-08-02T23:15:00-06:00',
        author: 'Enf',
      },
    });
    env06.put('hospitals/hanga_roa/cudyrCaptures/cap-r1006-02', {
      schemaVersion: 1,
      id: 'cap-r1006-02',
      censusDate: '2026-08-02',
      observationIds: ['obs-r1006-0100', 'obs-r1006-2315'],
      receivedAt: '2026-08-04T18:00:00.000Z',
      receivedBy: 'n@example.com',
      verifiedRunId: 'run-r1006',
      captureContexts: [],
      capture: {
        id: 'cg-r1006-02',
        clinicalEpisodeId: ep06,
        sourceRunId: 'run-r1006',
        observedAt: '2026-08-04T18:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 2,
      },
    });
    await env06.hospital.firestore.runTransaction(async (tx: unknown) => {
      const mMap = await readMonthIndicesForDatesInTx(tx, env06.hospital, [
        '2026-08-01',
        '2026-08-02',
      ]);
      applyDirtyMarksToMonthsInTx(tx, mMap, {
        dates: ['2026-08-01', '2026-08-02'],
        kind: 'cudyr-history',
        operationId: 'op-r1006',
        onlyMutable: true,
      });
    });
    const full06 = await readMonthProjection(
      env06.hospital,
      { month: '2026-08', detail: 'full' },
      nowSep
    );
    expect(full06.days['2026-08-01'].state).toBe('conforme');
    expect(full06.days['2026-08-02'].state).toBe('conforme');
    expect(full06.readIncomplete).toBe(false);

    // R10-07: Only capture for 31/08 is a D+2 (`02/09`) capture with one missing obs -> MUST NOT freeze conforme!
    const env07 = createControllableHospital();
    const ep07 = 'ep-r1007-dplus2';
    env07.put('hospitals/hanga_roa/dailyRecords/2026-08-31', {
      date: '2026-08-31',
      lastUpdated: '2026-08-31T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R1007',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep07,
          bedMode: 'Cama',
          admissionDate: '2026-08-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env07.put('hospitals/hanga_roa/cudyrHistory/obs-r1007-valid', {
      schemaVersion: 1,
      id: 'obs-r1007-valid',
      eventKey: 'ev-r1007-valid',
      censusDate: '2026-08-31',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-09-03T18:00:00.000Z',
      lastVerifiedAt: '2026-09-03T18:00:00.000Z',
      firstCapturedBy: 'n@example.com',
      firstCaptureRunId: 'run-r1007',
      lastVerifiedRunId: 'run-r1007',
      captureCensusDate: '2026-09-02',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: ep07,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r1007',
        category: 'C2',
        recordedAt: '2026-08-31T23:15:00-06:00',
        author: 'Enf',
      },
    });
    env07.put('hospitals/hanga_roa/cudyrCaptures/cap-r1007-d2', {
      schemaVersion: 1,
      id: 'cap-r1007-d2',
      censusDate: '2026-09-02',
      observationIds: ['obs-r1007-valid', 'obs-r1007-missing'],
      receivedAt: '2026-09-03T18:00:00.000Z',
      receivedBy: 'n@example.com',
      verifiedRunId: 'run-r1007',
      captureContexts: [],
      capture: {
        id: 'cg-r1007-d2',
        clinicalEpisodeId: ep07,
        sourceRunId: 'run-r1007',
        observedAt: '2026-09-03T18:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 2,
      },
    });
    const aug07 = await readMonthProjection(
      env07.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    expect(aug07.days['2026-08-31'].state).not.toBe('conforme');

    // R10-08a: Delete ONLY `cudyrDischargeCorrections/{ep}` while audits & marker exist before materialization!
    const env08 = createControllableHospital();
    const ep08 = 'ep-r1008-delcorr';
    seedDay(env08, '2026-08-01', ep08, 'C2', '2026-08-04T18:00:00.000Z');
    seedDay(env08, '2026-08-02', ep08, 'C2', '2026-08-04T18:00:00.000Z');
    await saveDischargeCorrection({
      hospital: env08.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env08.hospital.firestore.runTransaction(fn),
      actor,
      data: {
        kind: 'correct-discharge',
        schemaVersion: 1,
        confirmed: true,
        clinicalEpisodeId: ep08,
        authorityDate: '2026-08-01',
        actualDischarge: { date: '2026-08-01', time: '17:15', timeZone: 'Pacific/Easter' },
        reason: 'Corrección rev 1 para prueba R10-08.',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000100801',
      },
    });
    const corrKey08 = [...env08.docs.keys()].find(k => k.includes('/cudyrDischargeCorrections/'))!;
    const savedCorr08 = env08.docs.get(corrKey08)!.data;
    env08.del(corrKey08);
    const res08a = await readMonthProjection(
      env08.hospital,
      { month: '2026-08', detail: 'full' },
      nowSep
    );
    expect(res08a.days['2026-08-02'].state).not.toBe('conforme');
    expect(res08a.readIncomplete).toBe(true);

    // R10-08b: Restore correction, add a contradictory duplicate audit with revision 1 -> MUST fail closed!
    env08.put(corrKey08, savedCorr08);
    const origAuditKey08 = [...env08.docs.keys()].find(k => k.includes('/cudyrDischargeAudit/'))!;
    const origAudit08 = env08.docs.get(origAuditKey08)!.data;
    env08.put(`${origAuditKey08}-dup`, {
      ...origAudit08,
      id: `${origAudit08.id}-dup`,
      actualDischarge: { date: '2026-08-03', time: '14:00', timeZone: 'Pacific/Easter' },
    });
    const res08b = await readMonthProjection(
      env08.hospital,
      { month: '2026-08', detail: 'full' },
      nowSep
    );
    expect(res08b.days['2026-08-02'].state).not.toBe('conforme');
    expect(res08b.readIncomplete).toBe(true);

    // R10-09 & R10-10 & R10-16: Clean approved month 2026-09!
    const env09 = createControllableHospital();
    seedDay(env09, '2026-09-01', 'ep-r1009-copy', 'C2', '2026-09-04T18:00:00.000Z');
    for (let day = 2; day <= 30; day += 1) {
      const d = `2026-09-${String(day).padStart(2, '0')}`;
      env09.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
        date: d,
        lastUpdated: `${d}T23:00:00.000Z`,
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
    }
    const init09 = await readMonthProjection(
      env09.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    const approvalDays09 = Object.values(
      init09.days as Record<string, { date: string; revision: number; fingerprint: string }>
    )
      .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint }))
      .sort((a, b) => a.date.localeCompare(b.date));
    await saveCudyrCensusApproval({
      hospital: env09.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env09.hospital.firestore.runTransaction(fn),
      actor: { uid: 'admin-1', email: 'a@example.com', name: 'Admin', role: 'admin' },
      data: {
        schemaVersion: 1,
        action: 'approve_census',
        confirmed: true,
        policyVersion: 3,
        month: '2026-09',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000101001',
        reason: 'Cierre válido para pruebas R10-09/10/16.',
        days: approvalDays09,
      },
    });

    // R10-10a: Replacing `revisions/{approvalId}` with `{}` MUST fail full read AND remove Oficial!
    const revAuditKey10 = [...env09.docs.keys()].find(k =>
      k.includes('/cudyrVerifiedContexts/2026-09/revisions/')
    )!;
    const savedAudit10 = env09.docs.get(revAuditKey10)!.data;
    env09.put(revAuditKey10, {});
    const full10a = await readMonthProjection(
      env09.hospital,
      { month: '2026-09', detail: 'full' },
      nowOct
    );
    expect(full10a.readIncomplete).toBe(true);
    const ind10a = await readIndicatorSummary(env09.hospital, { throughMonth: '2026-09' }, nowOct);
    expect(ind10a.months['2026-09'].quality).not.toBe('Oficial');

    // R10-10b: Deleting audit doc AND removing `official.approvalId` while keeping `official` MUST fail too!
    env09.del(revAuditKey10);
    const idx09Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
    const savedIdx09 = env09.docs.get(idx09Path)!.data as Record<string, unknown>;
    const strippedOfficial = { ...(savedIdx09.official as Record<string, unknown>) };
    delete strippedOfficial.approvalId;
    env09.put(idx09Path, { ...savedIdx09, official: strippedOfficial });
    const full10b = await readMonthProjection(
      env09.hospital,
      { month: '2026-09', detail: 'full' },
      nowOct
    );
    expect(full10b.readIncomplete).toBe(true);
    const ind10b = await readIndicatorSummary(env09.hospital, { throughMonth: '2026-09' }, nowOct);
    expect(ind10b.months['2026-09'].quality).not.toBe('Oficial');
    // Restore valid official audit & index for R10-09 & R10-16!
    env09.put(revAuditKey10, savedAudit10);
    env09.put(idx09Path, savedIdx09);

    // R10-09: Copying 01/09 index entry & revision doc onto 02/09 MUST fail closed with `data-loss`!
    const env09Copy = env09.cloneCleanSources();
    const init09c = await readMonthProjection(
      env09Copy.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    const rev1Path = `hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-01_r${init09c.days['2026-09-01'].revision}`;
    const rev2Path = `hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-02_r${init09c.days['2026-09-01'].revision}`;
    env09Copy.put(rev2Path, env09Copy.docs.get(rev1Path)!.data);
    const idx09c = env09Copy.docs.get(idx09Path)!.data as {
      days: Record<string, Record<string, unknown>>;
    };
    idx09c.days['2026-09-02'] = { ...idx09c.days['2026-09-01'] };
    env09Copy.put(idx09Path, idx09c as unknown as Record<string, unknown>);
    await expect(
      readMonthProjection(env09Copy.hospital, { month: '2026-09', detail: 'full' }, nowOct)
    ).rejects.toMatchObject({ code: 'data-loss' });

    // R10-16: Corrupt `rows:[null]` on a `conforme` day marked dirty (`onlyMutable:false`) without
    // source changes MUST fail `data-loss` immediately on the VERY FIRST read!
    const env16c = createControllableHospital();
    seedDay(env16c, '2026-09-01', 'ep-r1016-c', 'C2', '2026-09-04T18:00:00.000Z');
    const init16c = await readMonthProjection(
      env16c.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(init16c.days['2026-09-01'].state).toBe('conforme');
    const nullPacked16 = gzipSync(
      Buffer.from(JSON.stringify({ rows: [null], coverage: {}, archive: {} }), 'utf8')
    );
    const rev16cPath = `hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-01_r${init16c.days['2026-09-01'].revision}`;
    env16c.put(rev16cPath, { ...env16c.docs.get(rev16cPath)!.data, payload: nullPacked16 });
    await env16c.hospital.firestore.runTransaction(async (tx: unknown) => {
      const mMap = await readMonthIndicesForDatesInTx(tx, env16c.hospital, ['2026-09-01']);
      applyDirtyMarksToMonthsInTx(tx, mMap, {
        dates: ['2026-09-01'],
        kind: 'manual',
        operationId: 'op-r1016-conf',
        onlyMutable: false,
      });
    });
    await expect(
      readMonthProjection(env16c.hospital, { month: '2026-09', detail: 'full' }, nowOct)
    ).rejects.toMatchObject({ code: 'data-loss' });

    // R10-16b: On a `mutable` day marked dirty without source changes, Read 1 MUST immediately repair & bump revision!
    const env16m = createControllableHospital();
    env16m.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      date: '2026-08-01',
      lastUpdated: '2026-08-01T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R1016M',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-r1016-m',
          bedMode: 'Cama',
          admissionDate: '2026-07-30',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const init16m = await readMonthProjection(
      env16m.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    expect(init16m.days['2026-08-01'].state).toBe('pending');
    const rev16mPath = `hospitals/hanga_roa/cudyrMonths/2026-08/days/2026-08-01_r${init16m.days['2026-08-01'].revision}`;
    env16m.put(rev16mPath, { ...env16m.docs.get(rev16mPath)!.data, payload: nullPacked16 });
    await env16m.hospital.firestore.runTransaction(async (tx: unknown) => {
      const mMap = await readMonthIndicesForDatesInTx(tx, env16m.hospital, ['2026-08-01']);
      applyDirtyMarksToMonthsInTx(tx, mMap, {
        dates: ['2026-08-01'],
        kind: 'manual',
        operationId: 'op-r1016-mut',
        onlyMutable: false,
      });
    });
    const firstRead16m = await readMonthProjection(
      env16m.hospital,
      { month: '2026-08', detail: 'full' },
      nowSep
    );
    expect(firstRead16m.days['2026-08-01'].revision).toBeGreaterThan(
      init16m.days['2026-08-01'].revision
    );
    expect(firstRead16m.readIncomplete).toBe(false);
  });

  describe('Round 11 server & engine invariants', () => {
    const nowOct = new Date('2026-10-05T18:00:00.000Z');
    const nowSep = new Date('2026-09-05T18:00:00.000Z');
    const nowNov = new Date('2026-11-05T18:00:00.000Z');
    const engine = require('../../../functions/lib/generated/cudyrProjectionEngine.cjs');

    const seedRoundDay = (
      env: ReturnType<typeof createControllableHospital>,
      date: string,
      epId: string,
      category: string,
      observedAt: string,
      recordedAt?: string
    ) => seedObservedBedDay(env, date, epId, category, observedAt, { recordedAt });

    it('blocks intra-month documentary link to D+1 XLS cell when D+1 has a timed 20:15 evening score (R11-01)', async () => {
      // R11-01: Intra-month 01-02/10 `reviewed_documentary_context` linking 01/10 to XLS cell 02/10
      // (row 5, C2) while 02/10 has timed 20:15 evening score (fresh OR already frozen!) MUST block 01/10!
      const env01 = createControllableHospital();
      const actor01 = { uid: 'admin-1', email: 'a@example.com', name: 'Admin', role: 'admin' };
      const supReq01 = supplementRequest();
      supReq01.report.patients[0] = {
        ...supReq01.report.patients[0],
        patientName: 'Paciente R1101',
        document: '11.111.111-1',
        days: supReq01.report.patients[0].days.map(d =>
          d.sourceDate === '2026-10-02'
            ? { ...d, originalValue: 'C2', category: 'C2', state: 'category' as const }
            : { ...d, originalValue: '', category: null, state: 'blank' as const }
        ),
      };
      supReq01.file.base64 = supplementBytes(supReq01.report);
      const suppSaved01 = await saveCudyrSupplement({
        hospital: env01.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env01.hospital.firestore.runTransaction(fn),
        actor: actor01,
        data: {
          ...supReq01,
          operationId: '00000000-0000-4000-8000-000000110101',
          capture: {
            source: 'extension_monthly_report' as const,
            observedAt: '2026-10-05T18:00:00Z',
          },
        },
      });
      const sup01Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${suppSaved01.id}`;
      env01.put(sup01Path, {
        ...env01.docs.get(sup01Path)!.data,
        importedAt: '2026-10-05T18:00:00.000Z',
      });
      const evHash01 = createHash('sha256').update('ev-r1101').digest('hex');
      env01.put(`hospitals/hanga_roa/cudyrContextEvidence/${evHash01}`, {
        sha256: evHash01,
        base64: Buffer.from('ev-r1101').toString('base64'),
      });
      // Freeze 02/10 FIRST with 20:15 timed evening score!
      seedRoundDay(
        env01,
        '2026-10-02',
        'ep-r1101',
        'C2',
        '2026-10-04T18:00:00.000Z',
        '2026-10-02T20:15:00-05:00'
      );
      const pre01 = await readMonthProjection(
        env01.hospital,
        { month: '2026-10', detail: 'control' },
        nowNov
      );
      expect(pre01.days['2026-10-02'].state).toBe('conforme');
      // Now add reviewed_documentary_context on 01/10 pointing to the exact same 02/10 XLS cell!
      env01.put('hospitals/hanga_roa/cudyrVerifiedContexts/2026-10', {
        schemaVersion: 1,
        month: '2026-10',
        revision: 1,
        verification: 'reviewed_documentary_context',
        entries: [
          {
            date: '2026-10-01',
            basis: 'reviewed_report_cell',
            clinicalEpisodeId: 'ep-r1101',
            document: '11.111.111-1',
            documentType: 'RUT',
            admissionAt: '2026-09-25T08:00:00-05:00',
            dischargeAt: '2026-10-05T12:00:00-05:00',
            modality: 'hospitalizacion',
            group: 'intermedia',
            bedId: 'R1',
            bedName: 'R1',
            reportId: suppSaved01.id,
            sourceRow: 5,
            evidenceHashes: [evHash01],
            reason: 'Prueba intra-mes R11-01.',
          },
        ],
        reconstructedDays: [
          { date: '2026-10-01', reason: 'Reconstruido R11-01', evidenceHashes: [evHash01] },
        ],
        files: [],
        reviewedBy: actor01,
        updatedAt: '2026-10-06T19:20:00.000Z',
      });
      await env01.hospital.firestore.runTransaction(async (tx: unknown) => {
        const mMap = await readMonthIndicesForDatesInTx(tx, env01.hospital, ['2026-10-01']);
        applyDirtyMarksToMonthsInTx(tx, mMap, {
          dates: ['2026-10-01'],
          kind: 'verified-context',
          operationId: 'op-r1101',
          onlyMutable: false,
        });
      });
      const res01 = await readMonthProjection(
        env01.hospital,
        { month: '2026-10', detail: 'control' },
        nowNov
      );
      expect(res01.days['2026-10-01'].state).not.toBe('conforme');
      expect(res01.days['2026-10-01'].approvable).toBe(false);
      expect(res01.days['2026-10-01'].categorized).toBe(0);
      // Clean recalc (both days together, unfrozen) MUST also block 01/10!
      const clean01 = await readMonthProjection(
        env01.cloneCleanSources().hospital,
        { month: '2026-10', detail: 'control' },
        nowNov
      );
      expect(clean01.days['2026-10-01'].state).not.toBe('conforme');
      expect(clean01.days['2026-10-01'].approvable).toBe(false);
      expect(clean01.days['2026-10-01'].categorized).toBe(0);
    });

    it('invalidates mutable prior-month day and aborts stale approval when next-month effective discharge is removed (R11-02)', async () => {
      // R11-02: Removing ONLY a discharge on 2026-09-01 (effective 2026-08-31 00:30) MUST invalidate
      // mutable 2026-08-30 (both census & documentary-reconstructed 0-eligible!) AND abort stale approval!
      const env02 = createControllableHospital();
      for (let day = 1; day <= 31; day += 1) {
        const d = `2026-08-${String(day).padStart(2, '0')}`;
        if (d === '2026-08-30') continue;
        env02.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
          date: d,
          lastUpdated: `${d}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      // 2026-08-30 has 1 patient (`ep-r1102`) in a reconstructed day (state='pending', approvable=true when discharged before cutoff!)
      env02.put('hospitals/hanga_roa/dailyRecords/2026-08-30', {
        date: '2026-08-30',
        lastUpdated: '2026-08-30T23:00:00.000Z',
        beds: {
          R1: {
            bedId: 'R1',
            patientName: 'Paciente R1102',
            rut: '11.111.111-1',
            documentType: 'RUT',
            clinicalEpisodeId: 'ep-r1102',
            bedMode: 'Cama',
            admissionDate: '2026-08-25',
            admissionTime: '08:00',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      env02.put('hospitals/hanga_roa/cudyrVerifiedContexts/2026-08', {
        schemaVersion: 1,
        month: '2026-08',
        revision: 0,
        verification: 'reviewed_documentary_context',
        entries: [],
        reconstructedDays: [
          { date: '2026-08-30', reason: 'Reconstruido R11-02', evidenceHashes: [] },
        ],
      });
      env02.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
        date: '2026-09-01',
        lastUpdated: '2026-09-01T23:00:00.000Z',
        beds: {},
        discharges: [
          {
            id: 'dis-r1102',
            bedId: 'R1',
            bedName: 'R1',
            patientName: 'Paciente R1102',
            rut: '11.111.111-1',
            time: '00:30',
            movementDate: '2026-08-31',
            clinicalEpisodeId: 'ep-r1102',
          },
        ],
        transfers: [],
        cma: [],
      });
      const init02 = await readMonthProjection(
        env02.hospital,
        { month: '2026-08', detail: 'control' },
        nowSep
      );
      expect(init02.days['2026-08-30'].eligible).toBe(0);
      expect(init02.days['2026-08-30'].approvable).toBe(true);
      const staleApprovalDays02 = Object.values(
        init02.days as Record<string, { date: string; revision: number; fingerprint: string }>
      )
        .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint }))
        .sort((a, b) => a.date.localeCompare(b.date));
      // Now remove ONLY the discharge from 2026-09-01!
      env02.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
        date: '2026-09-01',
        lastUpdated: '2026-09-02T10:00:00.000Z',
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
      await expect(
        saveCudyrCensusApproval({
          hospital: env02.hospital,
          runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
            env02.hospital.firestore.runTransaction(fn),
          actor: { uid: 'admin-1', email: 'a@example.com', name: 'Admin', role: 'admin' },
          data: {
            schemaVersion: 1,
            action: 'approve_census',
            confirmed: true,
            policyVersion: 3,
            month: '2026-08',
            expectedRevision: 0,
            operationId: '00000000-0000-4000-8000-000000110201',
            reason: 'Aprobación obsoleta tras retiro de egreso en 01/09.',
            days: staleApprovalDays02,
          },
        })
      ).rejects.toMatchObject({ code: 'aborted' });
      const after02 = await readMonthProjection(
        env02.hospital,
        { month: '2026-08', detail: 'control' },
        nowSep
      );
      expect(after02.days['2026-08-30'].eligible).toBe(1);
      expect(after02.days['2026-08-30'].approvable).toBe(false);
    });

    it('fails detail=full and census approval when a cross-month discharge observation is deleted (R11-03)', async () => {
      // R11-03: Deleting an observation on 2026-09-01 that provided the discharge for 2026-08-30
      // MUST fail `detail: 'full'` (`readIncomplete: true`) AND fail `saveCudyrCensusApproval` (`data-loss`)!
      const env03 = createControllableHospital();
      for (let day = 1; day <= 31; day += 1) {
        const d = `2026-08-${String(day).padStart(2, '0')}`;
        env03.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
          date: d,
          lastUpdated: `${d}T23:00:00.000Z`,
          beds:
            d === '2026-08-30'
              ? {
                  R1: {
                    bedId: 'R1',
                    patientName: 'Paciente R1103',
                    rut: '11.111.111-1',
                    documentType: 'RUT',
                    clinicalEpisodeId: 'ep-r1103',
                    bedMode: 'Cama',
                    admissionDate: '2026-08-25',
                    admissionTime: '08:00',
                  },
                }
              : {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      env03.put('hospitals/hanga_roa/cudyrHistory/obs-r1103-0901', {
        id: 'obs-r1103-0901',
        censusDate: '2026-09-01',
        captureCensusDate: '2026-09-01',
        eventKey: 'ev-r1103-0901',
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
        evaluation: {
          clinicalEpisodeId: 'ep-r1103',
          source: 'Eloísa · Gestión de Camas',
          category: 'C2',
          recordedAt: '2026-09-01T21:00:00-05:00',
          author: 'Enf',
          isDeleted: false,
        },
      });
      const init03 = await readMonthProjection(
        env03.hospital,
        { month: '2026-08', detail: 'control' },
        nowSep
      );
      expect(init03.days['2026-08-30'].eligible).toBe(0);
      expect(init03.days['2026-08-30'].state).toBe('conforme');
      const approvalDays03 = Object.values(
        init03.days as Record<string, { date: string; revision: number; fingerprint: string }>
      )
        .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint }))
        .sort((a, b) => a.date.localeCompare(b.date));
      // Delete the determinant 2026-09-01 observation!
      env03.del('hospitals/hanga_roa/cudyrHistory/obs-r1103-0901');
      const full03 = await readMonthProjection(
        env03.hospital,
        { month: '2026-08', detail: 'full' },
        nowSep
      );
      expect(full03.readIncomplete).toBe(true);
      await expect(
        saveCudyrCensusApproval({
          hospital: env03.hospital,
          runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
            env03.hospital.firestore.runTransaction(fn),
          actor: { uid: 'admin-1', email: 'a@example.com', name: 'Admin', role: 'admin' },
          data: {
            schemaVersion: 1,
            action: 'approve_census',
            confirmed: true,
            policyVersion: 3,
            month: '2026-08',
            expectedRevision: 0,
            operationId: '00000000-0000-4000-8000-000000110301',
            reason: 'Intento de cierre tras borrado de observación 01/09.',
            days: approvalDays03,
          },
        })
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('blocks conforme and approval on blank capture observationId or prior-date capture with missing observation (R11-04, R11-13)', async () => {
      // R11-04 & R11-13: Blank observationId in capture (`['obs-valid', '']`) AND capture with
      // `censusDate < date` + missing obs MUST BOTH block `conforme` and approval!
      const env04 = createControllableHospital();
      seedRoundDay(env04, '2026-08-31', 'ep-r1104', 'C2', '2026-09-02T18:00:00.000Z');
      env04.del('hospitals/hanga_roa/cudyrCaptures/cap-ep-r1104-2026-08-31');
      env04.put('hospitals/hanga_roa/cudyrCaptures/cap-r1104-blank', {
        id: 'cap-r1104-blank',
        censusDate: '2026-09-02',
        receivedAt: '2026-09-02T18:00:00.000Z',
        observationIds: ['obs-ep-r1104-2026-08-31', ''],
        captureContexts: [],
        capture: {
          id: 'run-r1104-blank',
          clinicalEpisodeId: 'ep-r1104',
          status: 'observed',
          metadataStatus: 'complete',
          observedAt: '2026-09-02T18:00:00.000Z',
          part: 0,
          totalParts: 1,
          totalEvaluations: 2,
        },
      });
      const res04 = await readMonthProjection(
        env04.hospital,
        { month: '2026-08', detail: 'control' },
        nowSep
      );
      expect(res04.days['2026-08-31'].state).not.toBe('conforme');
      expect(res04.days['2026-08-31'].approvable).toBe(false);

      const env13 = createControllableHospital();
      seedRoundDay(env13, '2026-08-31', 'ep-r1113', 'C2', '2026-09-02T18:00:00.000Z');
      env13.del('hospitals/hanga_roa/cudyrCaptures/cap-ep-r1113-2026-08-31');
      env13.put('hospitals/hanga_roa/cudyrCaptures/cap-r1113-earlier', {
        id: 'cap-r1113-earlier',
        censusDate: '2026-08-30',
        receivedAt: '2026-09-02T18:00:00.000Z',
        observationIds: ['obs-ep-r1113-2026-08-31', 'obs-r1113-missing'],
        captureContexts: [],
        capture: {
          id: 'run-r1113-earlier',
          clinicalEpisodeId: 'ep-r1113',
          status: 'observed',
          metadataStatus: 'complete',
          observedAt: '2026-09-02T18:00:00.000Z',
          part: 0,
          totalParts: 1,
          totalEvaluations: 2,
        },
      });
      const res13 = await readMonthProjection(
        env13.hospital,
        { month: '2026-08', detail: 'control' },
        nowSep
      );
      expect(res13.days['2026-08-31'].state).not.toBe('conforme');
      expect(res13.days['2026-08-31'].approvable).toBe(false);
    });

    it('enforces discharge audit integrity across post-mat contradictions, duplicate docIds, and marker drift (R11-05, R11-06, R11-14)', async () => {
      // R11-05, R11-06 & R11-14: Discharge audit integrity (post-mat contradictory audit, duplicate docId
      // with same `data.id` before mat, and marker `operation` drift in control & full)!
      const env05 = createControllableHospital();
      for (let day = 1; day <= 30; day += 1) {
        const d = `2026-09-${String(day).padStart(2, '0')}`;
        if (d === '2026-09-01') {
          seedRoundDay(env05, d, 'ep-r1105', 'C2', '2026-09-04T18:00:00.000Z');
        } else {
          env05.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
            date: d,
            lastUpdated: `${d}T23:00:00.000Z`,
            beds: {},
            discharges: [],
            transfers: [],
            cma: [],
          });
        }
      }
      await saveDischargeCorrection({
        hospital: env05.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env05.hospital.firestore.runTransaction(fn),
        actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
        data: {
          kind: 'correct-discharge',
          schemaVersion: 1,
          confirmed: true,
          clinicalEpisodeId: 'ep-r1105',
          authorityDate: '2026-09-01',
          actualDischarge: { date: '2026-09-02', time: '14:00', timeZone: 'Pacific/Easter' },
          reason: 'Alta real verificada para R11-05/06/14.',
          expectedRevision: 0,
          operationId: '00000000-0000-4000-8000-000000110501',
        },
      });
      const init05 = await readMonthProjection(
        env05.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(init05.days['2026-09-01'].state).toBe('conforme');
      const approvalDays05 = Object.values(
        init05.days as Record<string, { date: string; revision: number; fingerprint: string }>
      )
        .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint }))
        .sort((a, b) => a.date.localeCompare(b.date));
      const origAuditPath05 = [...env05.docs.keys()].find(k =>
        k.includes('/cudyrDischargeAudit/')
      )!;
      const origAudit05 = env05.docs.get(origAuditPath05)!.data;
      // R11-05: Insert contradictory rev-1 audit AFTER materialization!
      env05.put('hospitals/hanga_roa/cudyrDischargeAudit/contradictory-rev1', {
        ...origAudit05,
        id: 'contradictory-rev1',
        operationId: '00000000-0000-4000-8000-000000110599',
        actualDischarge: { date: '2026-09-01', time: '00:10', timeZone: 'Pacific/Easter' },
      });
      const full05 = await readMonthProjection(
        env05.hospital,
        { month: '2026-09', detail: 'full' },
        nowOct
      );
      expect(full05.readIncomplete).toBe(true);
      await expect(
        saveCudyrCensusApproval({
          hospital: env05.hospital,
          runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
            env05.hospital.firestore.runTransaction(fn),
          actor: { uid: 'admin-1', email: 'a@example.com', name: 'Admin', role: 'admin' },
          data: {
            schemaVersion: 1,
            action: 'approve_census',
            confirmed: true,
            policyVersion: 3,
            month: '2026-09',
            expectedRevision: 0,
            operationId: '00000000-0000-4000-8000-000000110502',
            reason: 'Intento de cierre con auditoría contradictoria R11-05.',
            days: approvalDays05,
          },
        })
      ).rejects.toMatchObject({ code: 'data-loss' });
      env05.del('hospitals/hanga_roa/cudyrDischargeAudit/contradictory-rev1');

      // R11-06: Insert duplicate doc under `0000-duplicate` keeping SAME internal `id` BEFORE materialization!
      const env06 = env05.cloneCleanSources();
      env06.put('hospitals/hanga_roa/cudyrDischargeAudit/0000-duplicate', {
        ...origAudit05,
        actualDischarge: { date: '2026-09-01', time: '00:10', timeZone: 'Pacific/Easter' },
      });
      const ctrl06 = await readMonthProjection(
        env06.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(ctrl06.days['2026-09-01'].state).not.toBe('conforme');
      expect(ctrl06.days['2026-09-01'].approvable).toBe(false);

      // R11-14: Changing ONLY `cudyrArchiveVersions/discharge-{key}.operation` to `'other-op'` MUST block `control` too!
      const env14 = env05.cloneCleanSources();
      const markerPath14 = [...env14.docs.keys()].find(k =>
        k.includes('/cudyrArchiveVersions/discharge-')
      )!;
      env14.put(markerPath14, { ...env14.docs.get(markerPath14)!.data, operation: 'other-op' });
      const ctrl14 = await readMonthProjection(
        env14.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(ctrl14.days['2026-09-01'].state).not.toBe('conforme');
      expect(ctrl14.days['2026-09-01'].approvable).toBe(false);
    });

    it('fails closed on deleted official.version, swapped day revision, or tampered index counts after approval (R11-07, R11-08)', async () => {
      // R11-07 & R11-08: Deleting ONLY `official.version`, swapping 01/09 for a different valid revision,
      // OR tampering `index.days['2026-09-01']` counts to 7/8 after approval MUST ALL fail closed!
      const env07 = createControllableHospital();
      seedRoundDay(env07, '2026-09-01', 'ep-r1107', 'C2', '2026-09-04T18:00:00.000Z');
      for (let day = 2; day <= 30; day += 1) {
        const d = `2026-09-${String(day).padStart(2, '0')}`;
        env07.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
          date: d,
          lastUpdated: `${d}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      const init07 = await readMonthProjection(
        env07.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      const approvalDays07 = Object.values(
        init07.days as Record<string, { date: string; revision: number; fingerprint: string }>
      )
        .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint }))
        .sort((a, b) => a.date.localeCompare(b.date));
      await saveCudyrCensusApproval({
        hospital: env07.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env07.hospital.firestore.runTransaction(fn),
        actor: { uid: 'admin-1', email: 'a@example.com', name: 'Admin', role: 'admin' },
        data: {
          schemaVersion: 1,
          action: 'approve_census',
          confirmed: true,
          policyVersion: 3,
          month: '2026-09',
          expectedRevision: 0,
          operationId: '00000000-0000-4000-8000-000000110701',
          reason: 'Cierre oficial válido para R11-07 y R11-08.',
          days: approvalDays07,
        },
      });
      const idx07Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const savedIdx07 = env07.docs.get(idx07Path)!.data as {
        official: Record<string, unknown>;
        days: Record<string, Record<string, unknown>>;
      };
      const revAuditKey07 = [...env07.docs.keys()].find(k =>
        k.includes('/cudyrVerifiedContexts/2026-09/revisions/')
      )!;
      const savedAudit07 = env07.docs.get(revAuditKey07)!.data;

      // R11-07: Delete ONLY `official.version` + replace audit doc with `{}` -> `full` MUST be incomplete & NOT official!
      const noVerOfficial = { ...savedIdx07.official };
      delete noVerOfficial.version;
      env07.put(idx07Path, { ...savedIdx07, official: noVerOfficial });
      env07.put(revAuditKey07, {});
      const full07 = await readMonthProjection(
        env07.hospital,
        { month: '2026-09', detail: 'full' },
        nowOct
      );
      expect(full07.readIncomplete).toBe(true);
      expect(full07.official).toBeUndefined();
      const ind07 = await readIndicatorSummary(env07.hospital, { throughMonth: '2026-09' }, nowOct);
      expect(ind07.months['2026-09'].quality).not.toBe('Oficial');
      env07.put(revAuditKey07, savedAudit07);
      env07.put(idx07Path, savedIdx07 as unknown as Record<string, unknown>);

      // R11-08a: Swap 01/09 index + revision for a DIFFERENT valid empty-day pair for 01/09!
      const altPayload08 = {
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
          censusSourceIds: [],
        },
        context: { neonatalContexts: {} },
      };
      const altFp08 = await engine.cudyrDayV3Fingerprint({ date: '2026-09-01', ...altPayload08 });
      const altDigest08 = await engine.cudyrDayClientContentDigest({
        date: '2026-09-01',
        ...altPayload08,
      });
      env07.put('hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-01_r9', {
        schemaVersion: 1,
        policyVersion: 3,
        month: '2026-09',
        date: '2026-09-01',
        revision: 9,
        fingerprint: altFp08,
        materializedAt: nowOct.toISOString(),
        encoding: 'gzip-json',
        payload: gzipSync(Buffer.from(JSON.stringify(altPayload08), 'utf8')),
      });
      const {
        daySummaryDigest: computeSummaryDigest11,
      } = require('../../../functions/lib/cudyr/cudyrMonthPayloadCodec.js');
      const swappedDay08 = {
        ...savedIdx07.days['2026-09-01'],
        revision: 9,
        fingerprint: altFp08,
        contentDigest: altDigest08,
        eligible: 0,
        categorized: 0,
      };
      env07.put(idx07Path, {
        ...savedIdx07,
        days: {
          ...savedIdx07.days,
          '2026-09-01': {
            ...swappedDay08,
            summaryDigest: computeSummaryDigest11('2026-09', '2026-09-01', swappedDay08),
          },
        },
      } as unknown as Record<string, unknown>);
      const full08a = await readMonthProjection(
        env07.hospital,
        { month: '2026-09', detail: 'full' },
        nowOct
      );
      expect(full08a.readIncomplete).toBe(true);
      expect(full08a.official).toBeUndefined();
      const ind08a = await readIndicatorSummary(
        env07.hospital,
        { throughMonth: '2026-09' },
        nowOct
      );
      expect(ind08a.months['2026-09'].quality).not.toBe('Oficial');

      // R11-08b: Restore real revision & tamper ONLY index counters (`eligible: 8, categorized: 7`)
      // even with a recomputed `summaryDigest`, verifying the deeper `verifyIndexOfficialAudit`
      // and full-read payload integrity layers (unrecomputed tampering is covered by R25-02).
      const tamperedDay08b = { ...savedIdx07.days['2026-09-01'], eligible: 8, categorized: 7 };
      env07.put(idx07Path, {
        ...savedIdx07,
        days: {
          ...savedIdx07.days,
          '2026-09-01': {
            ...tamperedDay08b,
            summaryDigest: computeSummaryDigest11('2026-09', '2026-09-01', tamperedDay08b),
          },
        },
      } as unknown as Record<string, unknown>);
      const ind08b = await readIndicatorSummary(
        env07.hospital,
        { throughMonth: '2026-09' },
        nowOct
      );
      expect(ind08b.months['2026-09'].quality).not.toBe('Oficial');
      expect(ind08b.months['2026-09'].categorized).not.toBe(7);
      await expect(
        readMonthProjection(env07.hospital, { month: '2026-09', detail: 'full' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('hydrates allCaptureObsById for Pass B newly discovered episodes without false missing-observation issues (R11-12)', async () => {
      // R11-12: Pass B newly discovered episode with valid capture + observation on 2026-09-02
      // MUST hydrate `allCaptureObsById` cleanly without a false missing-observation issue!
      const env12 = createControllableHospital();
      const ep12Shared = 'ep-r1112-shared';
      const ep12New = 'ep-r1112-new';
      env12.put('hospitals/hanga_roa/dailyRecords/2026-08-29', {
        date: '2026-08-29',
        lastUpdated: '2026-08-29T23:00:00.000Z',
        beds: {
          R2: {
            bedId: 'R2',
            patientName: 'Otro 29',
            rut: '99.999.999-9',
            documentType: 'RUT',
            clinicalEpisodeId: 'ep-r1112-other',
            bedMode: 'Cama',
            admissionDate: '2026-08-25',
            admissionTime: '08:00',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      env12.put('hospitals/hanga_roa/dailyRecords/2026-08-30', {
        date: '2026-08-30',
        lastUpdated: '2026-08-30T23:00:00.000Z',
        beds: {
          R1: {
            bedId: 'R1',
            patientName: 'Shared 12',
            rut: '22.222.222-2',
            documentType: 'RUT',
            clinicalEpisodeId: ep12Shared,
            bedMode: 'Cama',
            admissionDate: '2026-08-25',
            admissionTime: '08:00',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      env12.put('hospitals/hanga_roa/cudyrHistory/obs-r1112-0902', {
        id: 'obs-r1112-0902',
        censusDate: '2026-09-02',
        captureCensusDate: '2026-09-02',
        eventKey: 'ev-r1112-0902',
        captureContexts: [
          {
            clinicalEpisodeId: ep12New,
            rut: '77.777.777-7',
            patientName: 'Nuevo 12',
            section: 'census',
            bedId: 'R4',
            bedName: 'R4',
          },
        ],
        evaluation: {
          clinicalEpisodeId: ep12New,
          source: 'Eloísa · Gestión de Camas',
          category: 'C2',
          recordedAt: '2026-08-30T22:00:00-05:00',
          author: 'Enf',
          isDeleted: false,
        },
      });
      env12.put('hospitals/hanga_roa/cudyrCaptures/cap-r1112-0902', {
        id: 'cap-r1112-0902',
        censusDate: '2026-09-02',
        receivedAt: '2026-09-02T18:00:00.000Z',
        observationIds: ['obs-r1112-0902'],
        captureContexts: [],
        capture: {
          id: 'run-r1112-0902',
          clinicalEpisodeId: ep12New,
          status: 'observed',
          metadataStatus: 'complete',
          observedAt: '2026-09-02T18:00:00.000Z',
          part: 0,
          totalParts: 1,
          totalEvaluations: 1,
        },
      });
      await readMonthProjection(env12.hospital, { month: '2026-08', detail: 'control' }, nowSep);
      env12.put('hospitals/hanga_roa/dailyRecords/2026-08-29', {
        date: '2026-08-29',
        lastUpdated: '2026-09-02T20:00:00.000Z',
        beds: {
          R2: {
            bedId: 'R2',
            patientName: 'Otro 29',
            rut: '99.999.999-9',
            documentType: 'RUT',
            clinicalEpisodeId: 'ep-r1112-other',
            bedMode: 'Cama',
            admissionDate: '2026-08-25',
            admissionTime: '08:00',
          },
        },
        discharges: [
          {
            id: 'dis-r1112-29',
            bedId: 'R1',
            bedName: 'R1',
            patientName: 'Shared 12',
            rut: '22.222.222-2',
            time: '14:00',
            movementDate: '2026-08-29',
            clinicalEpisodeId: ep12Shared,
          },
        ],
        transfers: [],
        cma: [],
      });
      let d30Reads12 = 0;
      const origGetAll12 = env12.hospital.firestore.getAll;
      env12.hospital.firestore.getAll = async (...args: unknown[]) => {
        const last = args[args.length - 1];
        const isFieldMask = Boolean(last && typeof last === 'object' && 'fieldMask' in last);
        if (
          !isFieldMask &&
          args.some(r => (r as { path?: string })?.path?.endsWith('/dailyRecords/2026-08-30'))
        ) {
          d30Reads12 += 1;
          if (d30Reads12 === 2) {
            env12.put('hospitals/hanga_roa/dailyRecords/2026-08-30', {
              date: '2026-08-30',
              lastUpdated: '2026-09-02T20:05:00.000Z',
              beds: {
                R1: {
                  bedId: 'R1',
                  patientName: 'Shared 12',
                  rut: '22.222.222-2',
                  documentType: 'RUT',
                  clinicalEpisodeId: ep12Shared,
                  bedMode: 'Cama',
                  admissionDate: '2026-08-25',
                  admissionTime: '08:00',
                },
                R4: {
                  bedId: 'R4',
                  patientName: 'Nuevo 12',
                  rut: '77.777.777-7',
                  documentType: 'RUT',
                  clinicalEpisodeId: ep12New,
                  bedMode: 'Cama',
                  admissionDate: '2026-08-25',
                  admissionTime: '08:00',
                },
              },
              discharges: [],
              transfers: [],
              cma: [],
            });
          }
        }
        return origGetAll12(...args);
      };
      const inc12 = await readMonthProjection(
        env12.hospital,
        { month: '2026-08', detail: 'control' },
        nowSep
      );
      const d30Changed12 = inc12.changedDays.find((d: { date: string }) => d.date === '2026-08-30');
      expect(d30Changed12?.issues || []).toEqual([]);
    });

    it('fails closed with data-loss when an exclusion omits its date even with recalculated fingerprint (R11-15)', async () => {
      // R11-15: Exclusion without `date` (even with recalculated fingerprint!) MUST fail `data-loss`!
      const env15 = createControllableHospital();
      seedRoundDay(env15, '2026-09-01', 'ep-r1115', 'C2', '2026-09-04T18:00:00.000Z');
      const init15 = await readMonthProjection(
        env15.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      const rev15Path = `hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-01_r${init15.days['2026-09-01'].revision}`;
      const rev15Doc = env15.docs.get(rev15Path)!.data as { payload: Buffer };
      const unpacked15 = JSON.parse(gunzipSync(rev15Doc.payload).toString('utf8'));
      unpacked15.exclusions = [{ id: 'excl-no-date', reason: 'Sin fecha' }];
      const fp15 = await engine.cudyrDayV3Fingerprint({ date: '2026-09-01', ...unpacked15 });
      env15.put(rev15Path, {
        ...rev15Doc,
        fingerprint: fp15,
        payload: gzipSync(Buffer.from(JSON.stringify(unpacked15), 'utf8')),
      });
      const idx15Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const idx15 = env15.docs.get(idx15Path)!.data as {
        days: Record<string, Record<string, unknown>>;
      };
      idx15.days['2026-09-01'].fingerprint = fp15;
      env15.put(idx15Path, idx15 as unknown as Record<string, unknown>);
      await expect(
        readMonthProjection(env15.hospital, { month: '2026-09', detail: 'full' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('fails immediately with data-loss when a conforme revision doc is deleted right before publish tx (R11-19)', async () => {
      // R11-19: Deleting a `conforme` day's revision doc via `setBeforeNextTx` right before publish tx
      // MUST fail `data-loss` immediately on the VERY FIRST read!
      const env19 = createControllableHospital();
      seedRoundDay(env19, '2026-09-01', 'ep-r1119', 'C2', '2026-09-04T18:00:00.000Z');
      const init19 = await readMonthProjection(
        env19.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(init19.days['2026-09-01'].state).toBe('conforme');
      await env19.hospital.firestore.runTransaction(async (tx: unknown) => {
        const mMap = await readMonthIndicesForDatesInTx(tx, env19.hospital, ['2026-09-01']);
        applyDirtyMarksToMonthsInTx(tx, mMap, {
          dates: ['2026-09-01'],
          kind: 'manual',
          operationId: 'op-r1119',
          onlyMutable: false,
        });
      });
      const rev19Path = `hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-01_r${init19.days['2026-09-01'].revision}`;
      env19.setBeforeNextTx(async () => {
        env19.del(rev19Path);
      });
      await expect(
        readMonthProjection(env19.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
    });
  });

  describe('Round 12 server & engine invariants', () => {
    const nowSep = new Date('2026-09-05T18:00:00.000Z');
    const nowOct = new Date('2026-10-06T18:00:00.000Z');
    const nowNov = new Date('2026-11-05T18:00:00.000Z');
    const actor = { uid: 'admin-1', email: 'a@example.com', name: 'Admin', role: 'admin' };

    const seedRoundDay = (
      env: ReturnType<typeof createControllableHospital>,
      date: string,
      epId: string,
      category: string,
      observedAt: string,
      recordedAt?: string
    ) => seedObservedBedDay(env, date, epId, category, observedAt, { recordedAt });

    it('marks prior month dirty and bumps monthGuard on late capture carrying retroactive discharge in captureContexts (R12-01)', async () => {
      // R12-01: Late capture without `sourcePlacements`, carrying retroactive discharge in `captureContexts`
      // MUST mark prior month dirty AND bump `monthGuard_{prevMonth}` (even during first materialization)!
      const env01 = createControllableHospital();
      for (let day = 1; day <= 31; day += 1) {
        const d = `2026-08-${String(day).padStart(2, '0')}`;
        env01.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
          date: d,
          lastUpdated: `${d}T23:00:00.000Z`,
          beds:
            d === '2026-08-30'
              ? {
                  R1: {
                    bedId: 'R1',
                    patientName: 'Paciente R1201',
                    rut: '11.111.111-1',
                    documentType: 'RUT',
                    clinicalEpisodeId: 'ep-r1201',
                    bedMode: 'Cama',
                    admissionDate: '2026-08-25',
                    admissionTime: '08:00',
                  },
                }
              : {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      const policy01 = {
        schemaVersion: 2,
        mode: 'preview',
        clinicalBatchMode: 'enforced',
        revision: 1,
      };
      env01.put('hospitals/hanga_roa/settings/rayenImportPolicy', policy01);
      env01.put('hospitals/hanga_roa/dailyRecords/2026-09-02', {
        date: '2026-09-02',
        lastUpdated: '2026-09-02T23:00:00.000Z',
        rayenSync: { runId: 'run-r1201-late', at: '2026-09-02T20:00:00.000Z', status: 'applied' },
        rayenSyncHistory: [
          { id: 'run-r1201-late', sourceDate: '2026-09-02', status: 'applied', policy: policy01 },
        ],
        beds: {},
        discharges: [
          {
            id: 'dis-r1201',
            bedId: 'R1',
            bedName: 'R1',
            patientName: 'Paciente R1201',
            rut: '11.111.111-1',
            time: '00:20',
            movementDate: '2026-08-31',
            clinicalEpisodeId: 'ep-r1201',
          },
        ],
        transfers: [],
        cma: [],
      });
      const init01 = await readMonthProjection(
        env01.hospital,
        { month: '2026-08', detail: 'control' },
        nowSep
      );
      expect(init01.days['2026-08-30'].eligible).toBe(1);
      const fns01 = createCudyrHistoryFunctions({
        firestore: env01.hospital.firestore,
        resolveRoleForEmail: async () => 'nurse_hospital',
        hasCallableClinicalAccess: async () => true,
      });
      await fns01.archiveCudyrHistorySantiago.run({
        data: {
          schemaVersion: 1,
          authorityDate: '2026-09-02',
          runId: 'run-r1201-late',
          evaluations: [],
          capture: {
            id: 'cap-r1201-late-0001',
            clinicalEpisodeId: 'ep-r1201',
            sourceRunId: 'run-r1201-late',
            status: 'observed',
            metadataStatus: 'complete',
            observedAt: '2026-09-02T20:00:00.000Z',
            part: 0,
            totalParts: 1,
            totalEvaluations: 0,
          },
        },
        auth: { uid: 'u1', token: { email: 'n@example.com', role: 'nurse_hospital' } },
      });
      const after01 = await readMonthProjection(
        env01.hospital,
        { month: '2026-08', detail: 'control' },
        nowSep
      );
      const clean01 = await readMonthProjection(
        env01.cloneCleanSources().hospital,
        { month: '2026-08', detail: 'control' },
        nowSep
      );
      expect(after01.days['2026-08-30'].eligible).toBe(0);
      expect(clean01.days['2026-08-30'].eligible).toBe(0);
    });

    it('projects 20:15 evening score despite D+1 01:00 dawn observation so prior month cannot claim XLS cell (R12-02)', async () => {
      // R12-02: Dawn observation on D+1 (`02/10 01:00` with `censusDate: 2026-10-01`) MUST NOT prevent
      // projecting `dailyRecords/2026-10-01`'s `20:15` evening score so `2026-09-30` cannot claim XLS `01/10`!
      const env02 = createControllableHospital();
      const supReq02 = supplementRequest();
      supReq02.report.patients[0] = {
        ...supReq02.report.patients[0],
        patientName: 'Paciente R1202',
        document: '11.111.111-1',
        days: supReq02.report.patients[0].days.map(d =>
          d.sourceDate === '2026-10-01'
            ? { ...d, originalValue: 'C2', category: 'C2', state: 'category' as const }
            : { ...d, originalValue: '', category: null, state: 'blank' as const }
        ),
      };
      supReq02.file.base64 = supplementBytes(supReq02.report);
      const savedSup02 = await saveCudyrSupplement({
        hospital: env02.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env02.hospital.firestore.runTransaction(fn),
        actor,
        data: {
          ...supReq02,
          operationId: '00000000-0000-4000-8000-000000120201',
          capture: {
            source: 'extension_monthly_report' as const,
            observedAt: '2026-10-05T18:00:00Z',
          },
        },
      });
      env02.put(`hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup02.id}`, {
        ...env02.docs.get(`hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup02.id}`)!.data,
        importedAt: '2026-10-05T18:00:00.000Z',
      });
      env02.put('hospitals/hanga_roa/dailyRecords/2026-09-30', {
        date: '2026-09-30',
        lastUpdated: '2026-09-30T23:00:00.000Z',
        beds: {
          R1: {
            bedId: 'R1',
            patientName: 'Paciente R1202',
            rut: '11.111.111-1',
            documentType: 'RUT',
            clinicalEpisodeId: 'ep-r1202',
            bedMode: 'Cama',
            admissionDate: '2026-09-25',
            admissionTime: '08:00',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      env02.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
        date: '2026-10-01',
        lastUpdated: '2026-10-01T23:00:00.000Z',
        beds: {
          R1: {
            bedId: 'R1',
            patientName: 'Paciente R1202',
            rut: '11.111.111-1',
            documentType: 'RUT',
            clinicalEpisodeId: 'ep-r1202',
            bedMode: 'Cama',
            admissionDate: '2026-09-25',
            admissionTime: '08:00',
            evaluationScores: {
              cudyr: {
                category: 'C2',
                source: 'Eloísa · Gestión de Camas',
                recordedAt: '2026-10-01T20:15:00-05:00',
                recordedDate: '2026-10-01',
                author: 'Enf',
              },
            },
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      // Dawn observation on censusDate 2026-10-01 (`2026-10-02T01:00` -> appDate = 2026-10-02, NOT 2026-10-01!)
      env02.put('hospitals/hanga_roa/cudyrHistory/obs-r1202-dawn', {
        id: 'obs-r1202-dawn',
        censusDate: '2026-10-01',
        captureCensusDate: '2026-10-02',
        eventKey: 'ev-r1202-dawn',
        captureContexts: [],
        evaluation: {
          clinicalEpisodeId: 'ep-r1202',
          source: 'Eloísa · Gestión de Camas',
          category: 'D1',
          recordedAt: '2026-10-02T01:00:00-05:00',
          author: 'Enf',
          isDeleted: false,
        },
      });
      const sep02 = await readMonthProjection(
        env02.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(sep02.days['2026-09-30'].categorized).toBe(0);
    });

    it('refreshes legacy v3 index missing episodeSourceStamps and aborts stale approval (R12-03)', async () => {
      // R12-03: Legacy v3 index missing `episodeSourceStamps['2026-09-01']` MUST refresh & abort stale approval!
      const env03 = createControllableHospital();
      for (let day = 1; day <= 31; day += 1) {
        const d = `2026-08-${String(day).padStart(2, '0')}`;
        env03.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
          date: d,
          lastUpdated: `${d}T23:00:00.000Z`,
          beds:
            d === '2026-08-30'
              ? {
                  R1: {
                    bedId: 'R1',
                    patientName: 'Paciente R1203',
                    rut: '11.111.111-1',
                    documentType: 'RUT',
                    clinicalEpisodeId: 'ep-r1203',
                    bedMode: 'Cama',
                    admissionDate: '2026-08-25',
                    admissionTime: '08:00',
                  },
                }
              : {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      env03.put('hospitals/hanga_roa/cudyrVerifiedContexts/2026-08', {
        schemaVersion: 1,
        month: '2026-08',
        revision: 0,
        verification: 'reviewed_documentary_context',
        entries: [],
        reconstructedDays: [
          { date: '2026-08-30', reason: 'Reconstruido R12-03', evidenceHashes: [] },
        ],
      });
      env03.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
        date: '2026-09-01',
        lastUpdated: '2026-09-01T23:00:00.000Z',
        beds: {},
        discharges: [
          {
            id: 'dis-r1203',
            bedId: 'R1',
            bedName: 'R1',
            patientName: 'Paciente R1203',
            rut: '11.111.111-1',
            time: '00:20',
            movementDate: '2026-08-31',
            clinicalEpisodeId: 'ep-r1203',
          },
        ],
        transfers: [],
        cma: [],
      });
      const init03 = await readMonthProjection(
        env03.hospital,
        { month: '2026-08', detail: 'control' },
        nowSep
      );
      const approvalDays03 = Object.values(
        init03.days as Record<string, { date: string; revision: number; fingerprint: string }>
      )
        .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint }))
        .sort((a, b) => a.date.localeCompare(b.date));
      // Simulate legacy v3 index without `episodeSourceStamps['2026-09-01']` & remove boundary discharge!
      const idx03Path = 'hospitals/hanga_roa/cudyrMonths/2026-08';
      const idx03 = env03.docs.get(idx03Path)!.data as {
        days: Record<string, Record<string, unknown>>;
      };
      delete idx03.days['2026-08-30'].episodeSourceStamps;
      env03.put(idx03Path, idx03 as unknown as Record<string, unknown>);
      env03.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
        date: '2026-09-01',
        lastUpdated: '2026-09-02T10:00:00.000Z',
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
      await expect(
        saveCudyrCensusApproval({
          hospital: env03.hospital,
          runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
            env03.hospital.firestore.runTransaction(fn),
          actor,
          data: {
            schemaVersion: 1,
            action: 'approve_census',
            confirmed: true,
            policyVersion: 3,
            month: '2026-08',
            expectedRevision: 0,
            operationId: '00000000-0000-4000-8000-000000120301',
            reason: 'Aprobación obsoleta sin sello 01/09.',
            days: approvalDays03,
          },
        })
      ).rejects.toMatchObject({ code: 'aborted' });
      const after03 = await readMonthProjection(
        env03.hospital,
        { month: '2026-08', detail: 'control' },
        nowSep
      );
      expect(after03.days['2026-08-30'].eligible).toBe(1);
    });

    it('binds determinant observation via Firestore doc.id when internal id field is omitted (R12-04)', async () => {
      // R12-04: Determinant observation WITHOUT internal `id` field MUST still bind via Firestore doc.id!
      const env04 = createControllableHospital();
      for (let day = 1; day <= 31; day += 1) {
        const d = `2026-08-${String(day).padStart(2, '0')}`;
        env04.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
          date: d,
          lastUpdated: `${d}T23:00:00.000Z`,
          beds:
            d === '2026-08-30'
              ? {
                  R1: {
                    bedId: 'R1',
                    patientName: 'Paciente R1204',
                    rut: '11.111.111-1',
                    documentType: 'RUT',
                    clinicalEpisodeId: 'ep-r1204',
                    bedMode: 'Cama',
                    admissionDate: '2026-08-25',
                    admissionTime: '08:00',
                  },
                }
              : {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      env04.put('hospitals/hanga_roa/cudyrHistory/obs-r1204-noid', {
        censusDate: '2026-09-01',
        captureCensusDate: '2026-09-01',
        eventKey: 'ev-r1204',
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
        evaluation: {
          clinicalEpisodeId: 'ep-r1204',
          source: 'Eloísa · Gestión de Camas',
          category: 'C2',
          recordedAt: '2026-09-01T21:00:00-05:00',
          author: 'Enf',
          isDeleted: false,
        },
      });
      const init04 = await readMonthProjection(
        env04.hospital,
        { month: '2026-08', detail: 'control' },
        nowSep
      );
      expect(init04.days['2026-08-30'].eligible).toBe(0);
      env04.del('hospitals/hanga_roa/cudyrHistory/obs-r1204-noid');
      const full04 = await readMonthProjection(
        env04.hospital,
        { month: '2026-08', detail: 'full' },
        nowSep
      );
      expect(full04.readIncomplete).toBe(true);
    });

    it('blocks conforme and approval on duplicate obs IDs in 1-part capture or contradictory multi-part totals (R12-05)', async () => {
      // R12-05: Duplicate obs IDs in 1-part capture (`['obs1', 'obs1']`) & multi-part contradictory
      // `totalEvaluations` MUST BOTH fail `conforme` and approval!
      const env05a = createControllableHospital();
      seedRoundDay(env05a, '2026-08-31', 'ep-r1205a', 'C2', '2026-09-02T18:00:00.000Z');
      env05a.put('hospitals/hanga_roa/cudyrCaptures/cap-ep-r1205a-2026-08-31', {
        id: 'cap-ep-r1205a-2026-08-31',
        censusDate: '2026-08-31',
        receivedAt: '2026-09-02T18:00:00.000Z',
        observationIds: ['obs-ep-r1205a-2026-08-31', 'obs-ep-r1205a-2026-08-31'],
        captureContexts: [],
        capture: {
          id: 'run-r1205a',
          clinicalEpisodeId: 'ep-r1205a',
          status: 'observed',
          metadataStatus: 'complete',
          observedAt: '2026-09-02T18:00:00.000Z',
          part: 0,
          totalParts: 1,
          totalEvaluations: 1,
        },
      });
      const res05a = await readMonthProjection(
        env05a.hospital,
        { month: '2026-08', detail: 'control' },
        nowSep
      );
      expect(res05a.days['2026-08-31'].state).not.toBe('conforme');
      expect(res05a.days['2026-08-31'].approvable).toBe(false);

      const env05b = createControllableHospital();
      seedRoundDay(env05b, '2026-08-31', 'ep-r1205b', 'C2', '2026-09-02T18:00:00.000Z');
      env05b.del('hospitals/hanga_roa/cudyrCaptures/cap-ep-r1205b-2026-08-31');
      env05b.put('hospitals/hanga_roa/cudyrCaptures/cap-r1205b-p0', {
        id: 'cap-r1205b-p0',
        censusDate: '2026-08-31',
        receivedAt: '2026-09-02T18:00:00.000Z',
        observationIds: ['obs-ep-r1205b-2026-08-31'],
        captureContexts: [],
        capture: {
          id: 'run-r1205b',
          clinicalEpisodeId: 'ep-r1205b',
          status: 'observed',
          metadataStatus: 'complete',
          observedAt: '2026-09-02T18:00:00.000Z',
          part: 0,
          totalParts: 2,
          totalEvaluations: 2,
        },
      });
      env05b.put('hospitals/hanga_roa/cudyrCaptures/cap-r1205b-p1', {
        id: 'cap-r1205b-p1',
        censusDate: '2026-08-31',
        receivedAt: '2026-09-02T18:00:00.000Z',
        observationIds: [],
        captureContexts: [],
        capture: {
          id: 'run-r1205b',
          clinicalEpisodeId: 'ep-r1205b',
          status: 'observed',
          metadataStatus: 'complete',
          observedAt: '2026-09-02T18:00:00.000Z',
          part: 1,
          totalParts: 2,
          totalEvaluations: 1,
        },
      });
      const res05b = await readMonthProjection(
        env05b.hospital,
        { month: '2026-08', detail: 'control' },
        nowSep
      );
      expect(res05b.days['2026-08-31'].state).not.toBe('conforme');
      expect(res05b.days['2026-08-31'].approvable).toBe(false);
    });

    it('blocks conforme and approval on string revision corrections or deleted/altered discharge markers (R12-06, R12-15)', async () => {
      // R12-06 & R12-15: Correction with string `revision: "1"` (no audit!) AND deleted/altered discharge
      // marker MUST BOTH block `conforme` and approval!
      const env06 = createControllableHospital();
      seedRoundDay(env06, '2026-09-01', 'ep-r1206', 'C2', '2026-09-04T18:00:00.000Z');
      env06.put(`hospitals/hanga_roa/cudyrDischargeCorrections/${dischargeKey('ep-r1206')}`, {
        clinicalEpisodeId: 'ep-r1206',
        revision: '1',
        operationId: '00000000-0000-4000-8000-000000120601',
        actualDischarge: { date: '2026-09-01', time: '00:15', timeZone: 'Pacific/Easter' },
        reason: 'Revisión tipo string.',
      });
      const res06 = await readMonthProjection(
        env06.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(res06.days['2026-09-01'].state).not.toBe('conforme');
      expect(res06.days['2026-09-01'].approvable).toBe(false);

      const env15 = createControllableHospital();
      seedRoundDay(env15, '2026-09-01', 'ep-r1215', 'C2', '2026-09-04T18:00:00.000Z');
      await saveDischargeCorrection({
        hospital: env15.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env15.hospital.firestore.runTransaction(fn),
        actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
        data: {
          kind: 'correct-discharge',
          schemaVersion: 1,
          confirmed: true,
          clinicalEpisodeId: 'ep-r1215',
          authorityDate: '2026-09-01',
          actualDischarge: { date: '2026-09-02', time: '14:00', timeZone: 'Pacific/Easter' },
          reason: 'Alta real para probar borrado de marcador R12-15.',
          expectedRevision: 0,
          operationId: '00000000-0000-4000-8000-000000121501',
        },
      });
      const marker15 = [...env15.docs.keys()].find(k =>
        k.includes('/cudyrArchiveVersions/discharge-')
      )!;
      env15.del(marker15);
      const res15 = await readMonthProjection(
        env15.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(res15.days['2026-09-01'].state).not.toBe('conforme');
      expect(res15.days['2026-09-01'].approvable).toBe(false);
    });

    it('degrades control, unchanged, and indicator when official audit doc is missing, legacy, or tampered (R12-07, R12-08, R12-16)', async () => {
      // R12-07, R12-08 & R12-16: Deleting/truncating official audit doc MUST degrade `control` AND
      // `unchanged` (not just `full`!); legacy v3 approval doc without `dayTotals` or mismatched
      // reason/approvedBy/day.approved MUST fail indicator & projection!
      const env07 = createControllableHospital();
      seedRoundDay(env07, '2026-09-01', 'ep-r1207', 'C2', '2026-09-04T18:00:00.000Z');
      for (let day = 2; day <= 30; day += 1) {
        const d = `2026-09-${String(day).padStart(2, '0')}`;
        env07.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
          date: d,
          lastUpdated: `${d}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      const init07 = await readMonthProjection(
        env07.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      const approvalDays07 = Object.values(
        init07.days as Record<string, { date: string; revision: number; fingerprint: string }>
      )
        .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint }))
        .sort((a, b) => a.date.localeCompare(b.date));
      await saveCudyrCensusApproval({
        hospital: env07.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env07.hospital.firestore.runTransaction(fn),
        actor,
        data: {
          schemaVersion: 1,
          action: 'approve_census',
          confirmed: true,
          policyVersion: 3,
          month: '2026-09',
          expectedRevision: 0,
          operationId: '00000000-0000-4000-8000-000000120701',
          reason: 'Cierre oficial válido R12-07/08/16.',
          days: approvalDays07,
        },
      });
      const approvedCtrl07 = await readMonthProjection(
        env07.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(approvedCtrl07.official?.version).toBeTruthy();
      const knownDays07 = Object.fromEntries(
        Object.values(
          approvedCtrl07.days as Record<string, { date: string; revision: number }>
        ).map(d => [d.date, d.revision])
      );
      const auditKey07 = [...env07.docs.keys()].find(k =>
        k.includes('/cudyrVerifiedContexts/2026-09/revisions/')
      )!;
      const savedAudit07 = env07.docs.get(auditKey07)!.data as {
        review: { censusApproval: Record<string, unknown> };
      };
      const idx07Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const savedIdx07 = env07.docs.get(idx07Path)!.data as {
        official: Record<string, unknown>;
        days: Record<string, Record<string, unknown>>;
      };
      // R12-07: Delete official audit doc -> BOTH `control` AND `unchanged` request MUST omit official & mark readIncomplete!
      env07.del(auditKey07);
      const ctrlUnch07 = await readMonthProjection(
        env07.hospital,
        {
          month: '2026-09',
          detail: 'control',
          knownRevision: approvedCtrl07.revision,
          knownDays: knownDays07,
        },
        nowOct
      );
      expect(ctrlUnch07.state).not.toBe('unchanged');
      expect(ctrlUnch07.official).toBeUndefined();
      expect(ctrlUnch07.readIncomplete).toBe(true);
      expect(ctrlUnch07.days['2026-09-01'].approved).toBeUndefined();

      // R12-08: Legacy v3 approval audit doc WITHOUT `dayTotals` MUST NOT pass as Oficial!
      const noTotalsAudit = JSON.parse(JSON.stringify(savedAudit07));
      delete noTotalsAudit.review.censusApproval.dayTotals;
      const {
        canonicalDigest,
      } = require('../../../functions/lib/cudyr/cudyrSupplementContract.js');
      const {
        daySummaryDigest: computeSummaryDigest12,
      } = require('../../../functions/lib/cudyr/cudyrMonthPayloadCodec.js');
      const legacyVer08 = canonicalDigest({
        policyVersion: 3,
        month: '2026-09',
        days: approvalDays07,
      });
      env07.put(auditKey07, noTotalsAudit);
      const alteredDay1208 = { ...savedIdx07.days['2026-09-01'], eligible: 8, categorized: 7 };
      env07.put(idx07Path, {
        ...savedIdx07,
        official: { ...savedIdx07.official, version: legacyVer08 },
        days: {
          ...savedIdx07.days,
          '2026-09-01': {
            ...alteredDay1208,
            summaryDigest: computeSummaryDigest12('2026-09', '2026-09-01', alteredDay1208),
          },
        },
      } as unknown as Record<string, unknown>);
      const ind08 = await readIndicatorSummary(env07.hospital, { throughMonth: '2026-09' }, nowOct);
      expect(ind08.months['2026-09'].quality).not.toBe('Oficial');

      // R12-16: Altering `official.reason` / `days['2026-09-01'].approved.approvedBy` MUST fail `control` & indicator!
      env07.put(auditKey07, savedAudit07 as unknown as Record<string, unknown>);
      env07.put(idx07Path, {
        ...savedIdx07,
        days: {
          ...savedIdx07.days,
          '2026-09-01': {
            ...savedIdx07.days['2026-09-01'],
            approved: {
              ...(savedIdx07.days['2026-09-01'].approved as Record<string, unknown>),
              approvedBy: 'Otro',
            },
          },
        },
      } as unknown as Record<string, unknown>);
      const ctrl16 = await readMonthProjection(
        env07.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(ctrl16.official).toBeUndefined();
      expect(ctrl16.readIncomplete).toBe(true);
      const ind16 = await readIndicatorSummary(env07.hospital, { throughMonth: '2026-09' }, nowOct);
      expect(ind16.months['2026-09'].quality).not.toBe('Oficial');
    });

    it('fails Read 1 with data-loss when a frozen conforme revision doc is deleted mid-publish (R12-17)', async () => {
      // R12-17: Deleting a frozen `conforme` day's revision doc mid-publish while publishing another day
      // MUST fail `data-loss` immediately on Read 1!
      const env17 = createControllableHospital();
      seedRoundDay(env17, '2026-09-01', 'ep-r1217-1', 'C2', '2026-09-04T18:00:00.000Z');
      env17.put('hospitals/hanga_roa/dailyRecords/2026-09-02', {
        date: '2026-09-02',
        lastUpdated: '2026-09-02T23:00:00.000Z',
        beds: {
          R2: {
            bedId: 'R2',
            patientName: 'Pendiente 02',
            rut: '22.222.222-2',
            documentType: 'RUT',
            clinicalEpisodeId: 'ep-r1217-2',
            bedMode: 'Cama',
            admissionDate: '2026-09-01',
            admissionTime: '08:00',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      const init17 = await readMonthProjection(
        env17.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(init17.days['2026-09-01'].state).toBe('conforme');
      expect(init17.days['2026-09-02'].state).toBe('pending');
      // Update pending day 02 so it re-materializes while 01 is frozen, and delete 01's revision right before tx!
      env17.put('hospitals/hanga_roa/dailyRecords/2026-09-02', {
        date: '2026-09-02',
        lastUpdated: '2026-09-05T10:00:00.000Z',
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
      const rev17FrozenPath = `hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-01_r${init17.days['2026-09-01'].revision}`;
      env17.setBeforeNextTx(async () => {
        env17.del(rev17FrozenPath);
      });
      await expect(
        readMonthProjection(env17.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('isolates documentary conflict on 01/10 without contaminating 02/10 on clean recalculation (R12-19)', async () => {
      // R12-19: Documentary conflict issue on 01/10 MUST NOT mention `2026-10-02` or contaminate 02/10 on clean recalc!
      const env19b = createControllableHospital();
      const supReq19 = supplementRequest();
      supReq19.report.patients[0] = {
        ...supReq19.report.patients[0],
        patientName: 'Paciente R1219',
        document: '11.111.111-1',
        days: supReq19.report.patients[0].days.map(d =>
          d.sourceDate === '2026-10-02'
            ? { ...d, originalValue: 'C2', category: 'C2', state: 'category' as const }
            : { ...d, originalValue: '', category: null, state: 'blank' as const }
        ),
      };
      supReq19.file.base64 = supplementBytes(supReq19.report);
      const savedSup19 = await saveCudyrSupplement({
        hospital: env19b.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env19b.hospital.firestore.runTransaction(fn),
        actor,
        data: {
          ...supReq19,
          operationId: '00000000-0000-4000-8000-000000121901',
          capture: {
            source: 'extension_monthly_report' as const,
            observedAt: '2026-10-05T18:00:00Z',
          },
        },
      });
      env19b.put(`hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup19.id}`, {
        ...env19b.docs.get(`hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup19.id}`)!.data,
        importedAt: '2026-10-05T18:00:00.000Z',
      });
      seedRoundDay(
        env19b,
        '2026-10-02',
        'ep-r1219',
        'C2',
        '2026-10-04T18:00:00.000Z',
        '2026-10-02T20:15:00-05:00'
      );
      env19b.put('hospitals/hanga_roa/cudyrVerifiedContexts/2026-10', {
        schemaVersion: 1,
        month: '2026-10',
        revision: 1,
        verification: 'reviewed_documentary_context',
        entries: [
          {
            date: '2026-10-01',
            basis: 'reviewed_report_cell',
            clinicalEpisodeId: 'ep-r1219',
            document: '11.111.111-1',
            documentType: 'RUT',
            admissionAt: '2026-09-25T08:00:00-05:00',
            dischargeAt: '2026-10-05T12:00:00-05:00',
            modality: 'hospitalizacion',
            group: 'intermedia',
            bedId: 'R1',
            bedName: 'R1',
            reportId: savedSup19.id,
            sourceRow: 5,
            evidenceHashes: [],
            reason: 'Prueba no contaminación R12-19.',
          },
        ],
        reconstructedDays: [
          { date: '2026-10-01', reason: 'Reconstruido R12-19', evidenceHashes: [] },
        ],
        files: [],
        reviewedBy: actor,
        updatedAt: '2026-10-06T19:20:00.000Z',
      });
      const clean19 = await readMonthProjection(
        env19b.hospital,
        { month: '2026-10', detail: 'control' },
        nowNov
      );
      expect(clean19.days['2026-10-01'].state).toBe('pending');
      expect(clean19.days['2026-10-02'].state).toBe('conforme');
    });
  });
});
