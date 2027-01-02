import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import {
  projectCudyrPeriod,
  serializeNeonatalContextsForDate,
} from '@/services/cudyr/cudyrProjectionEngine';
import {
  classifyCudyrDay,
  cudyrDayClientContentDigest,
  cudyrDayV3Fingerprint,
} from '@/services/cudyr/cudyrDayStatus';
import {
  applyLocalPendingCudyrOverlay,
  mergeCudyrMonthProjection,
  sliceCudyrReportDataset,
  type CudyrMonthProjectionV3Reply,
} from '@/services/cudyr/cudyrMonthProjectionService';
import { prepareCudyrCensusApproval } from '@/services/cudyr/cudyrCensusApproval';
import {
  cudyrReportCache,
  cudyrReportIsVerified,
} from '@/features/cudyr/services/cudyrReportCache';
import { recoverCudyrMonthlyReports } from '@/features/cudyr/recovery/cudyrMonthlyRecovery';
import { admitSyntheticSession, clearSyntheticSession } from '@/tests/utils/syntheticSession';
import { pendingCudyrRecoveryPlan } from '@/features/cudyr/recovery/cudyrMonthlyRecoveryPlan';
import { planCudyrReads } from '@/features/rayen-import/domain/cudyrCapturePlan';
import { createClinicalCudyrCoordinator } from '@/features/rayen-import/services/clinicalCudyrCoordinator';
import { createDailyCudyrRecoveryReader } from '@/features/rayen-import/workflow/dailyCudyrRecoveryReader';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { CudyrReportInput } from '@/services/cudyr/cudyrReportModel';
import type { CudyrDayStatusSummary, CudyrReportRow } from '@/types/domain/cudyrReport';
import type { PatientData } from '@/types/domain/patient';
import {
  confirmedReportInput,
  reportCap,
  reportCoverage,
  reportEloisaInput,
  reportMonthDates,
  reportObs,
  reportPatient,
  reportRecord,
  reportSupplement,
  type ReportSupplementRow,
} from './reportFixtures';

const require = createRequire(import.meta.url);
const cjsEngine = require('../../../../functions/lib/generated/cudyrProjectionEngine.cjs');

const SEP_DATES = reportMonthDates('2026-09', 30);
const D2 = '2026-10-02';
const D3 = '2026-10-03';
const D4 = '2026-10-04';
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const NURSE = { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' };
const CONFLICT_DAY: Partial<CudyrDayStatusSummary> = {
  state: 'pending',
  reason: 'identity_conflict',
  archiveState: 'pending',
  approvable: false,
  categorized: 0,
  review: 1,
};

type PeriodParams = Parameters<typeof projectCudyrPeriod>[0];
type PeriodResult = Awaited<ReturnType<typeof projectCudyrPeriod>>;

const project = (input: CudyrReportInput, extra: Partial<Omit<PeriodParams, 'input'>> = {}) =>
  projectCudyrPeriod({ input, supplements: [], reviews: [], ...extra });

const firstRow = async () => (await project(confirmedReportInput())).dataset.rows[0]!;

const cov = (date: string) => ({ date, state: 'disponible' as const, lastSyncedAt: '', runId: '' });

const sup = (
  rows: readonly ReportSupplementRow[],
  id = 'archive-v3-1',
  observedAt = '2026-11-02T17:00:00Z',
  month = '2026-10'
) => reportSupplement(rows, { id, month, observedAt });

const eloisaOct = (patch: Partial<CudyrReportInput> = {}) =>
  reportEloisaInput({ from: D2, to: D4, ...patch });

const octGapInput = (
  bedId: string,
  patient: PatientData,
  ep: string,
  category: string,
  tag: string
) =>
  eloisaOct({
    coverage: reportCoverage([D2, D3, D4], { [D3]: 'sin_censo' }),
    records: [reportRecord(D2, { [bedId]: patient }), reportRecord(D4, { [bedId]: patient })],
    observations: [
      reportObs({ clinicalEpisodeId: ep, category }, { id: `obs-${tag}`, eventKey: `ev-${tag}` }),
    ],
    captures: [
      reportCap(
        { clinicalEpisodeId: ep, observedAt: '2026-10-04T18:00:00Z' },
        { id: `cap-${tag}`, observationIds: [`obs-${tag}`], receivedAt: '2026-10-04T18:00:00Z' }
      ),
    ],
  });

const dayPart = (res: PeriodResult, date: string) => ({
  date,
  rows: res.dataset.rows.filter(r => r.date === date),
  coverage: res.dataset.coverage.find(d => d.date === date)!,
  archive: res.archiveByDate.get(date)!,
});

const freezeDay = (res: PeriodResult, date: string, withDate = false) => {
  const part = dayPart(res, date);
  const ctx = serializeNeonatalContextsForDate(
    part.rows,
    res.neonatalContexts,
    withDate ? date : undefined
  );
  return { ...part, context: ctx };
};

const dayStatus = (
  date: string,
  patch: Partial<CudyrDayStatusSummary> = {}
): CudyrDayStatusSummary => ({
  date,
  revision: 1,
  fingerprint: HASH_A,
  state: 'conforme',
  archiveState: 'complete',
  censusAccepted: true,
  approvable: true,
  needsEloisa: false,
  eligible: 1,
  categorized: 1,
  review: 0,
  excluded: 0,
  ...patch,
});

const sepStatuses = (fn: (date: string) => Partial<CudyrDayStatusSummary> = () => ({})) =>
  Object.fromEntries(SEP_DATES.map(d => [d, dayStatus(d, fn(d))]));

const v3Reply = (
  patch: Partial<CudyrMonthProjectionV3Reply> & Pick<CudyrMonthProjectionV3Reply, 'days'>
): CudyrMonthProjectionV3Reply => ({
  policyVersion: 3,
  state: 'ready',
  month: '2026-10',
  revision: 2,
  generatedAt: '2026-10-08T18:00:00Z',
  changedDays: [],
  removedDates: [],
  readIncomplete: false,
  ...patch,
});

const sepV3 = async (
  inputPatch: Partial<CudyrReportInput> = {},
  dayStatuses?: Record<string, CudyrDayStatusSummary>,
  monthRevision = 4
) => {
  const base = (
    await project(
      confirmedReportInput({
        from: '2026-09-01',
        to: '2026-09-30',
        generatedAt: '2026-10-05T18:00:00Z',
        coverage: reportCoverage(SEP_DATES),
        ...inputPatch,
      })
    )
  ).dataset;
  return {
    ...base,
    policyVersion: 3 as const,
    monthRevision,
    ...(dayStatuses ? { dayStatuses } : {}),
  };
};

const withSession = async (owner: string, fn: () => Promise<void>) => {
  admitSyntheticSession(owner, '1');
  try {
    await fn();
  } finally {
    clearSyntheticSession();
  }
};

const runSepRecovery = (
  deps: Partial<NonNullable<Parameters<typeof recoverCudyrMonthlyReports>[3]>>
) =>
  recoverCudyrMonthlyReports(
    '2026-09',
    new AbortController().signal,
    vi.fn(),
    {
      fetchReport: vi.fn(),
      readFile: vi.fn(),
      save: vi.fn(),
      load: vi.fn(),
      readCensus: vi.fn(),
      ...deps,
    },
    new Date('2026-10-05T18:00:00Z')
  );

const planFor = (conformeDates: string[], episodeId = 'ep-q-1') => {
  const patient = reportPatient({ clinicalEpisodeId: episodeId });
  const rec = DataFactory.createMockDailyRecord('2026-10-05', { beds: { R1: patient as never } });
  const plan = planCudyrReads(
    rec,
    [{ bedId: 'R1', clinicalCrib: false, patient: patient as never }],
    { archiveCudyrCapture: vi.fn(), conformeCudyrDates: new Set(conformeDates) }
  );
  return { patient, rec, plan };
};

describe('PR 3 CUDYR projection engine parity, day lifecycle & selective sync', () => {
  it('produces identical output between TypeScript client engine and bundled Node CJS engine', async () => {
    const mother = reportPatient({
      bedId: 'H5C2',
      clinicalEpisodeId: 'ep-mother-p',
      patientName: 'Ana Sofía Prueba',
      firstName: 'Ana Sofía',
      lastName: 'Prueba',
      secondLastName: '',
      rut: '11.111.111-1',
      cudyr: undefined,
      clinicalCrib: reportPatient({
        bedId: 'H5C2',
        bedMode: 'Cuna',
        clinicalEpisodeId: 'ep-crib-p',
        patientName: 'Rn De Ana Prueba',
        rut: '',
        cudyr: undefined,
      }),
    });
    const params: PeriodParams = {
      input: octGapInput('H5C2', mother, 'ep-mother-p', 'C2', 'm-1'),
      supplements: [
        sup([
          [10, 'Ana Sofía Prueba', '11111111-1', 'C2', 3],
          [11, 'RN DE ANA PRUEBA', '11111111-1', 'D1', 3],
        ]),
      ],
      reviews: [],
    };
    const tsResult = await projectCudyrPeriod(params);
    const cjsResult: PeriodResult = await cjsEngine.projectCudyrPeriod(params);

    expect(cjsResult.dataset.rows).toEqual(tsResult.dataset.rows);
    expect(cjsResult.dataset.coverage).toEqual(tsResult.dataset.coverage);
    expect([...cjsResult.archiveByDate.entries()]).toEqual([...tsResult.archiveByDate.entries()]);

    const tsHash = await cudyrDayV3Fingerprint(dayPart(tsResult, '2026-10-02'));
    const cjsHash = await cjsEngine.cudyrDayV3Fingerprint(dayPart(cjsResult, '2026-10-02'));
    expect(cjsHash).toBe(tsHash);
    expect(cjsHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('preserves frozen conforme days verbatim even under a contradictory XLS while bridging continuity to mutable target days', async () => {
    const adult = reportPatient({
      bedId: 'R1',
      clinicalEpisodeId: 'ep-cont-v3',
      patientName: 'Paciente Continuo',
      rut: '22.222.222-2',
      admissionDate: '2026-10-01',
      admissionTime: '10:00',
      cudyr: undefined,
    });
    const initial = await project(octGapInput('R1', adult, 'ep-cont-v3', 'B2', 'c-1'));
    const frozenDay2 = freezeDay(initial, D2);
    const reprojected = await project(
      eloisaOct({
        coverage: reportCoverage([D3, D4], { [D3]: 'sin_censo' }),
        records: [reportRecord(D4, { R1: adult })],
      }),
      {
        supplements: [
          sup([[10, 'Paciente Continuo', '22222222-2', 'D3', 3]], 'archive-contradictory'),
        ],
        frozenDays: [frozenDay2],
        targetDates: new Set([D3, D4]),
      }
    );

    expect(reprojected.dataset.rows.filter(r => r.date === D2)).toEqual(frozenDay2.rows);
    expect(reprojected.archiveByDate.get(D2)).toEqual(frozenDay2.archive);
    expect(
      reprojected.dataset.rows.filter(
        r => r.date === D3 && r.contextSource === 'hhr_census_continuity'
      )
    ).toHaveLength(1);
  });

  const DST_DAY = '2026-04-04';
  const LIFECYCLE_CASES = [
    {
      label: 'open before DST noon (17:59Z)',
      hhmm: '17:59',
      arch: 'open' as const,
      exp: { state: 'open', needsEloisa: false },
    },
    {
      label: 'conforme with confirmed absence (18:01Z)',
      hhmm: '18:01',
      kind: 'absent' as const,
      exp: { state: 'conforme', eligible: 1, categorized: 0, needsEloisa: false },
    },
    {
      label: 'approvable documentary reconstruction',
      hhmm: '18:01',
      kind: 'absent' as const,
      recon: true,
      exp: { state: 'pending', reason: 'census_missing', needsEloisa: false, approvable: true },
    },
    {
      label: 'identity conflict skips Eloísa fetch',
      hhmm: '18:01',
      kind: 'conflict' as const,
      arch: 'pending' as const,
      exp: { state: 'pending', reason: 'identity_conflict', needsEloisa: false },
    },
  ];

  it.each(LIFECYCLE_CASES)(
    'classifies CUDYR day lifecycle: $label',
    async ({ hhmm, kind, arch, recon, exp }) => {
      const archiveState = arch ?? ('complete' as const);
      const absentEv = {
        reportId: 'r1',
        sourceDate: '2026-04-05',
        checkedAt: '2026-04-06T12:00:00Z',
        state: 'absent' as const,
      };
      const row: CudyrReportRow = {
        ...(await firstRow()),
        date: DST_DAY,
        ...(kind === 'absent'
          ? { evaluation: null, cudyrStatus: 'sin_registro_observado', monthlyEvidence: absentEv }
          : kind === 'conflict'
            ? { cudyrStatus: 'por_revisar' }
            : {}),
      };
      const docRecon = {
        date: DST_DAY,
        reason: 'Reconstrucción documental',
        evidenceHashes: [HASH_A],
      };
      expect(
        classifyCudyrDay({
          date: DST_DAY,
          rows: [row],
          coverage: { ...cov(DST_DAY), ...(recon ? { documentaryReconstruction: docRecon } : {}) },
          archive: { date: DST_DAY, state: archiveState, reason: archiveState },
          now: new Date(`2026-04-05T${hhmm}:00Z`),
        })
      ).toMatchObject(exp);
    }
  );

  it('skips all Eloísa CUDYR reads, writes and monthly recovery calls for conforme dates and keeps offline overlay ephemeral', async () => {
    const conformeBoth = new Set(['2026-10-04', '2026-10-05']);
    const { patient, rec, plan } = planFor(['2026-10-04', '2026-10-05'], 'ep-sync-1');
    expect(plan).toMatchObject({
      needsRead: false,
      captureEpisodes: [],
      cudyrEpisodeIds: [],
      historicalCudyrEpisodeIds: [],
    });

    const [applyBatch, noop, captureSpy, loadDaySpy] = [vi.fn(), vi.fn(), vi.fn(), vi.fn()];
    const coordinator = createClinicalCudyrCoordinator({
      censusDate: '2026-10-05',
      clinicalEpisodeIds: ['ep-sync-1'],
      conformeCudyrDates: conformeBoth,
      source: {
        map: new Map([
          ['ep-sync-1', { source: 'gestion_camas', category: 'A1', observations: [] } as never],
        ]),
        historyAvailable: true,
        observedEpisodeIds: ['ep-sync-1'],
      },
      applyBatch,
      enqueueWrite: op => op(),
      onPersistenceEvidence: noop,
      onRetries: noop,
      onHistoricalPatch: noop,
      onAdministrativeOverridePreserved: noop,
      onError: noop,
    });
    expect((await coordinator.apply(patient as never, 'ep-sync-1', 'R1')).patient).toBe(patient);
    expect(applyBatch).not.toHaveBeenCalled();

    const reader = createDailyCudyrRecoveryReader({
      signal: new AbortController().signal,
      loadDay: loadDaySpy,
      now: () => new Date('2026-10-08T18:00:00Z'),
      capture: captureSpy,
      conformeDates: conformeBoth,
    });
    const recovery = await reader(rec, ['ep-sync-1'], { map: new Map(), historyAvailable: false });
    expect(recovery.errors).toEqual([]);
    expect(captureSpy).not.toHaveBeenCalled();
    expect(loadDaySpy).not.toHaveBeenCalled();

    const changed = (date: string, fingerprint: string, state: 'complete' | 'pending') => ({
      date,
      revision: 1,
      fingerprint,
      rows: [],
      coverage: cov(date),
      archive: { date, state, reason: state === 'complete' ? 'OK' : 'Conflicto' },
      exclusions: [],
      issues: [],
    });
    const merged = mergeCudyrMonthProjection(
      v3Reply({
        days: {
          '2026-10-01': dayStatus('2026-10-01'),
          [D2]: dayStatus(D2, { ...CONFLICT_DAY, fingerprint: HASH_B }),
        },
        changedDays: [changed('2026-10-01', HASH_A, 'complete'), changed(D2, HASH_B, 'pending')],
      })
    );
    expect(pendingCudyrRecoveryPlan(merged, new Date('2026-10-08T18:00:00Z')).dates).toEqual([]);

    const withRow = {
      ...merged,
      rows: [{ ...(await firstRow()), date: '2026-10-01', clinicalEpisodeId: 'ep-local-1' }],
    };
    const overlaid = applyLocalPendingCudyrOverlay(withRow, [
      { clinicalEpisodeId: 'ep-local-1', dates: ['2026-10-01'] },
    ]);
    expect(overlaid.rows[0]!.cudyrStatus).toBe('guardado_pendiente');
    expect(overlaid.dayStatuses?.['2026-10-01']).toMatchObject({
      reason: 'local_unsaved',
      approvable: false,
    });
    expect(overlaid.archivedCoverage?.find(d => d.date === '2026-10-01')?.state).toBe('pending');
    expect(overlaid.localPendingApplied).toBe(true);
    expect(withRow.rows[0]!.cudyrStatus).not.toBe('guardado_pendiente');
    expect(withRow.dayStatuses?.['2026-10-01']?.state).toBe('conforme');
  });

  it('maintains full vs incremental parity for a 00:30 discharge on frozen D+1 and reconciles discharge corrections on documentary-only episodes (P1-5, P2-9)', async () => {
    const patient = reportPatient({
      bedId: 'R1',
      clinicalEpisodeId: 'ep-0030',
      patientName: 'Paciente Alta Madrugada',
      rut: '44.444.444-4',
      admissionDate: '2026-10-01',
      admissionTime: '10:00',
      cudyr: undefined,
    });
    const d1Record = reportRecord('2026-10-02', { R1: patient });
    const d2Record = {
      ...reportRecord('2026-10-03', {}),
      discharges: [
        {
          id: 'dis-0030',
          bedName: 'R1',
          bedId: 'R1',
          bedType: 'Intermedia',
          patientName: patient.patientName,
          rut: patient.rut,
          diagnosis: 'Diagnóstico',
          status: 'Vivo' as const,
          time: '00:30',
          movementDate: '2026-10-03',
          clinicalEpisodeId: 'ep-0030',
        },
      ],
    };
    const fullInput = eloisaOct({
      to: '2026-10-03',
      generatedAt: '2026-10-05T18:00:00Z',
      coverage: reportCoverage(['2026-10-02', '2026-10-03']),
      records: [d1Record, d2Record],
    });
    const full = await project(fullInput);
    const findD1 = (res: PeriodResult) =>
      res.dataset.rows.find(r => r.date === '2026-10-02' && r.clinicalEpisodeId === 'ep-0030')!;
    const fullD1 = findD1(full);
    expect(fullD1.eligibility).toBe('no_elegible');
    expect(fullD1.movements).toHaveLength(1);

    const frozenD2 = freezeDay(full, '2026-10-03', true);
    expect(frozenD2.context.dailyMovements).toHaveLength(1);
    const incremental = await project(
      { ...fullInput, records: [d1Record], coverage: reportCoverage(['2026-10-02']) },
      { frozenDays: [frozenD2], targetDates: new Set(['2026-10-02']) }
    );
    const incD1 = findD1(incremental);
    expect(incD1).toMatchObject({
      eligibility: 'no_elegible',
      eligibilityReason: fullD1.eligibilityReason,
    });
    expect(incD1.movements).toHaveLength(1);

    // P2-9: Documentary-only episode with a discharge correction before 01:00 cutoff -> no_elegible.
    const docResult = await project(
      eloisaOct({
        to: '2026-10-02',
        coverage: reportCoverage(['2026-10-02'], { '2026-10-02': 'sin_censo' }),
        records: [],
        corrections: [
          {
            schemaVersion: 1,
            clinicalEpisodeId: '999001',
            revision: 1,
            operationId: '00000000-0000-4000-8000-000000000901',
            actualDischarge: { date: '2026-10-02', time: '22:00', timeZone: 'Pacific/Easter' },
            reason: 'Alta real previa al corte',
            authorityDate: '2026-10-02',
            admissionDate: '2026-10-01',
            sourceContexts: [],
            updatedAt: '2026-11-03T12:00:00Z',
            updatedBy: NURSE,
          },
        ],
      }),
      {
        supplements: [
          sup([[10, 'Paciente Documental', '55555555-5', 'C2', 3]], 'archive-doc-corr'),
        ],
        reviews: [
          {
            schemaVersion: 1,
            month: '2026-10',
            revision: 1,
            verification: 'reviewed_documentary_context',
            updatedAt: '2026-11-03T10:00:00Z',
            reviewedBy: NURSE,
            files: [],
            reconstructedDays: [
              { date: '2026-10-02', reason: 'Reconstruido', evidenceHashes: [HASH_A] },
            ],
            entries: [
              {
                date: '2026-10-02',
                reportId: 'archive-doc-corr',
                sourceRow: 10,
                clinicalEpisodeId: '999001',
                admissionAt: '2026-10-01T10:00:00-05:00',
                dischargeAt: '2026-10-04T10:00:00-05:00',
                modality: 'hospitalizacion',
                group: 'intermedia',
                bedId: 'R1',
                bedName: 'R1',
                document: '55555555-5',
                documentType: 'RUT',
                basis: 'reviewed_documentary_context',
                reason: 'Estadía verificada en PDF clínico.',
                evidenceHashes: [HASH_A],
              },
            ],
          },
        ],
      }
    );
    const docRow = docResult.dataset.rows.find(r => r.clinicalEpisodeId === '999001')!;
    expect(docRow.correction?.actualDischarge?.date).toBe('2026-10-02');
    expect(docRow.eligibility).toBe('no_elegible');
  });

  type Quadrant = [string, string[], boolean, string[], string[], string[], string[]];
  it.each<Quadrant>([
    ['Q1: D-1 & D conforme', ['2026-10-04', '2026-10-05'], false, [], [], [], []],
    ['Q2: D-1 conforme, D pending', ['2026-10-04'], true, ['ep-q-1'], [], ['ep-q-1'], ['ep-q-1']],
    ['Q3: D-1 pending, D conforme', ['2026-10-05'], true, [], ['ep-q-1'], ['ep-q-1'], ['ep-q-1']],
    ['Q4: D-1 & D pending', [], true, ['ep-q-1'], ['ep-q-1'], ['ep-q-1'], ['ep-q-1']],
  ])(
    'handles (D-1, D) conformance quadrant in planCudyrReads (P1-6): %s',
    (_label, conforme, needsRead, cudyr, historical, recovery, capture) => {
      expect(planFor(conforme).plan).toMatchObject({
        needsRead,
        cudyrEpisodeIds: cudyr,
        historicalCudyrEpisodeIds: historical,
        recoveryEpisodeIds: recovery,
        captureEpisodes: capture,
      });
    }
  );

  it('keeps clean cache pure of offline overlays, blocks approval on local pending/issues, and detects truncated merge gaps (P1-9, P1-10, P1-12)', () =>
    withSession('owner-overlay', async () => {
      const store = cudyrReportCache({}, 'owner-overlay:1', false);
      const base = await sepV3(
        {
          records: [
            reportRecord('2026-09-01', {
              R1: reportPatient({
                clinicalEpisodeId: 'ep-off-1',
                admissionDate: '2026-08-30',
                admissionTime: '10:00',
              }),
            }),
          ],
        },
        undefined,
        5
      );
      const cleanRows = [{ ...base.rows[0]!, date: '2026-09-01', clinicalEpisodeId: 'ep-off-1' }];
      const cleanArchive = SEP_DATES.map(d => ({
        date: d,
        state: 'complete' as const,
        reason: 'OK',
      }));
      const cleanCov = reportCoverage(SEP_DATES);
      const entries = await Promise.all(
        SEP_DATES.map(async (date, i) => {
          const contentDigest = await cudyrDayClientContentDigest({
            date,
            rows: i === 0 ? cleanRows : [],
            coverage: base.coverage[i] || cleanCov[i],
            archive: cleanArchive[i],
            exclusions: [],
            issues: [],
          });
          return [
            date,
            dayStatus(date, { contentDigest, eligible: i === 0 ? 1 : 0, categorized: 0 }),
          ];
        })
      );
      const cleanV3 = {
        ...base,
        dayStatuses: Object.fromEntries(entries),
        archivedCoverage: cleanArchive,
        rows: cleanRows,
      };

      expect(await prepareCudyrCensusApproval(cleanV3)).toHaveLength(30);

      store.put(cleanV3);
      const overlaid = applyLocalPendingCudyrOverlay(cleanV3, [
        { clinicalEpisodeId: 'ep-off-1', dates: ['2026-09-01'] },
      ]);
      await expect(prepareCudyrCensusApproval(overlaid)).rejects.toThrow();
      store.put(overlaid);
      expect(store.get('2026-09-01', '2026-09-30')?.rows[0]?.cudyrStatus).not.toBe(
        'guardado_pendiente'
      );

      const reply = v3Reply({
        state: 'unchanged',
        month: '2026-09',
        revision: 5,
        generatedAt: '2026-10-05T18:00:00Z',
        days: cleanV3.dayStatuses,
        monthIssues: [],
      });
      const prev = { ...cleanV3, to: '2026-09-10', coverage: cleanV3.coverage.slice(0, 10) };
      expect(mergeCudyrMonthProjection(reply, prev).readIncomplete).toBe(true);
    }));

  it('reports remainingDays for non-Eloísa blockers when 0 Eloísa calls are needed and preserves full-month daysAvailable (P2-4, P2-5)', () =>
    withSession('owner-rec', async () => {
      const dataset = await sepV3(
        {},
        sepStatuses(d => (d === '2026-09-15' ? CONFLICT_DAY : {}))
      );
      const patchDays = (ds: typeof dataset, patch: Record<string, CudyrDayStatusSummary>) => ({
        ...ds,
        dayStatuses: { ...ds.dayStatuses, ...patch },
      });
      const fetchReport = vi.fn();
      const outcome = await runSepRecovery({
        fetchReport,
        readCensus: vi.fn().mockResolvedValue(dataset),
      });
      expect(fetchReport).not.toHaveBeenCalled();
      expect(outcome).toMatchObject({ pendingDays: 0, remainingDays: ['2026-09-15'] });

      // P2-C & P2-5: 28 conforme + 1 needsEloisa + 1 doc-pending -> daysAvailable=30 & day 30 remains.
      const withBoth = patchDays(dataset, {
        '2026-09-15': dayStatus('2026-09-15', {
          ...CONFLICT_DAY,
          reason: 'missing_eloisa',
          needsEloisa: true,
        }),
        '2026-09-30': dayStatus('2026-09-30', {
          state: 'pending',
          reason: 'census_missing',
          censusAccepted: false,
        }),
      });
      const afterEloisa = patchDays(withBoth, {
        '2026-09-15': dayStatus('2026-09-15', { categorized: 0, review: 1, approvable: false }),
      });
      const readCensus = vi.fn().mockResolvedValueOnce(withBoth).mockResolvedValueOnce(afterEloisa);
      const sepSup = sup(
        [[10, 'Paciente', '11111111-1', 'C2', 16]],
        'sup-sep-1',
        '2026-10-05T18:00:00Z',
        '2026-09'
      );
      const post = await runSepRecovery({
        fetchReport: vi.fn().mockResolvedValue({
          base64: 'c3ludGhldGlj',
          fileName: 'cudyr_2026_09.xls',
          capturedAt: '2026-10-05T18:00:00Z',
        }),
        readFile: vi.fn().mockResolvedValue(sepSup.report),
        save: vi.fn().mockResolvedValue({ persisted: true, id: sepSup.id }),
        load: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([sepSup]),
        readCensus,
      });
      expect(readCensus).toHaveBeenCalledTimes(2);
      expect(post.verificationResult).toMatchObject({
        daysAvailable: 30,
        expectedDays: 30,
        censusIncomplete: false,
      });
      expect(post.remainingDays).toEqual(['2026-09-30']);
    }));

  it('blocks unmatched local pending items from official approval (P1-G)', async () => {
    const base = await sepV3(
      {},
      sepStatuses(() => ({ eligible: 0, categorized: 0 }))
    );
    const withUnmatched = applyLocalPendingCudyrOverlay(base, [
      { clinicalEpisodeId: 'ep-not-in-rows-yet', dates: ['2026-09-10'] },
    ]);
    expect(withUnmatched.localPendingApplied).toBe(true);
    expect(withUnmatched.dayStatuses?.['2026-09-10']?.approvable).toBe(false);
    await expect(prepareCudyrCensusApproval(withUnmatched)).rejects.toThrow();
  });

  it.each([
    {
      label: 'prevents month-boundary double categorization on Oct 01 20:15 obs (R3-02)',
      ep: 'ep-boundary-evening',
      name: 'Paciente Frontera Mes',
      supId: 'sup-oct-r302',
      annulled: false,
      checkCont: true,
    },
    {
      label: 'does not let unrelated annulled eventKey suppress live Oct 01 20:15 obs (R4-02)',
      ep: 'ep-r402-multi-event',
      name: 'Paciente Evento Dual',
      supId: 'sup-oct-r402',
      annulled: true,
      checkCont: false,
    },
  ])('$label', async ({ ep, name, supId, annulled, checkCont }) => {
    const patient = reportPatient({
      bedId: 'R1',
      patientName: name,
      rut: '12.345.678-5',
      clinicalEpisodeId: ep,
      admissionDate: '2026-09-28',
      admissionTime: '08:00',
    });
    const [sep30, oct01] = [
      reportRecord('2026-09-30', { R1: patient }),
      reportRecord('2026-10-01', { R1: patient }),
    ];
    const ctx = {
      clinicalEpisodeId: ep,
      section: 'census' as const,
      bedId: 'R1',
      patientName: name,
      rut: '12.345.678-5',
    };
    const makeObs = (id: string, recordedAt: string, isDeleted: boolean) =>
      reportObs(
        { clinicalEpisodeId: ep, sourceEvaluationId: id, recordedAt, isDeleted },
        {
          id,
          eventKey: id,
          censusDate: '2026-10-01',
          captureCensusDate: '2026-10-01',
          captureContexts: [ctx],
        }
      );
    const liveEve = makeObs('obs-live', '2026-10-01T20:15:00-05:00', false);
    const octObs = annulled
      ? [liveEve, makeObs('obs-del', '2026-10-02T08:40:00-05:00', true)]
      : [liveEve];
    const octSup = sup([[10, name, '12345678-5', 'C2', 1]], supId, '2026-10-05T18:00:00Z');
    const run = (
      dates: string[],
      records: (typeof sep30)[],
      observations: typeof octObs,
      nextDayObservations?: typeof octObs
    ) =>
      project(
        confirmedReportInput({
          from: dates[0],
          to: dates[dates.length - 1],
          generatedAt: '2026-10-05T19:00:00Z',
          records,
          observations,
          coverage: reportCoverage(dates),
        }),
        { supplements: [octSup], ...(nextDayObservations ? { nextDayObservations } : {}) }
      );
    const evals = (res: PeriodResult, d?: string) =>
      res.dataset.rows.filter(r => (!d || r.date === d) && r.evaluation).length;

    if (checkCont) {
      const continuous = await run(['2026-09-30', '2026-10-01'], [sep30, oct01], octObs);
      expect(continuous.dataset.rows).toHaveLength(2);
      expect(evals(continuous, '2026-09-30')).toBe(0);
      expect(evals(continuous, '2026-10-01')).toBe(1);
    }
    const sepOnly = await run(['2026-09-30'], [sep30], [], octObs);
    const octOnly = await run(['2026-10-01'], [oct01], octObs);
    expect(sepOnly.dataset.rows).toHaveLength(1);
    expect(evals(sepOnly)).toBe(0);
    expect(octOnly.dataset.rows).toHaveLength(1);
    expect(evals(octOnly)).toBe(1);
  });

  it('preserves unmatched local pending alert inside dayIssues when slicing 30 days to 29 days (R4-13)', async () => {
    const base = await sepV3({ generatedAt: '2026-10-05T19:00:00Z', records: [] }, undefined, 2);
    const overlaid = applyLocalPendingCudyrOverlay({ ...base, dayIssues: {}, monthIssues: [] }, [
      { clinicalEpisodeId: 'ep-unmatched-d15', dates: ['2026-09-15'] },
    ]);
    const sliced29 = sliceCudyrReportDataset(overlaid, '2026-09-01', '2026-09-29');
    expect(sliced29.issues.some(i => i.includes('Guardado pendiente'))).toBe(true);
    expect(cudyrReportIsVerified(sliced29, false, '')).toBe(false);
    expect(sliceCudyrReportDataset(overlaid, '2026-09-01', '2026-09-14').issues).toEqual([]);
  });
});
