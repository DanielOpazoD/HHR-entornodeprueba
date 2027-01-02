import { describe, expect, it } from 'vitest';
import { extractMaternalNameFromRnLabel } from '@/domain/patient/neonatalIdentityPrimitives';
import { buildCudyrReport, type CudyrReportInput } from '@/services/cudyr/cudyrReportModel';
import {
  buildCudyrNeonatalContexts,
  extendCudyrNeonatalContextsForContinuity,
} from '@/services/cudyr/cudyrNeonatalIdentity';
import { applyCudyrCensusContinuity } from '@/services/cudyr/cudyrCensusContinuity';
import { applyCudyrMonthlySources } from '@/services/cudyr/cudyrMonthlyProjection';
import { applyCudyrMonthlyAbsenceLinks } from '@/services/cudyr/cudyrMonthlyAbsenceLinks';
import { cudyrDayFingerprint } from '@/services/cudyr/cudyrCensusApproval';
import { cudyrArchiveCoverage } from '@/services/cudyr/cudyrArchiveCoverage';
import { cudyrExclusionSummary } from '@/features/cudyr/report/cudyrExclusionSummary';
import { verifyCudyrMonthlySources } from '@/features/cudyr/recovery/cudyrMonthlyVerification';
import { buildCudyrEssentialWorkbook } from '@/features/cudyr/export/cudyrEssentialWorkbook';
import type { ArchivedCudyrSupplement } from '@/services/cudyr/cudyrSupplementService';
import type { CudyrReportDataset } from '@/types/domain/cudyrReport';
import type { PatientData } from '@/types/domain/patient';
import {
  confirmedReportInput,
  reportCap,
  reportCapture,
  reportCoverage,
  reportEloisaInput,
  reportInput,
  reportObs,
  reportObservation,
  reportPatient,
  reportRecord,
  reportSupplement,
  type ReportSupplementRow,
} from './reportFixtures';

const RUT_M = '11.111.111-1';
const DOC_M = '11111111-1';
const RN_MARIA = 'RN DE MARIA PEREZ SOTO';
const D2 = '2026-10-02';
const D3 = '2026-10-03';
const D4 = '2026-10-04';
const D2_RANGE = { from: D2, to: D2 };

const sup = (
  rows: readonly ReportSupplementRow[],
  id = 'archive-1',
  observedAt = '2026-11-02T17:00:00Z',
  importedAt = '2026-11-02T18:00:00Z'
) => reportSupplement(rows, { id, observedAt, importedAt });

const OTHER_EXCEL = sup([[10, 'Otra Persona', '22222222-2', 'D1', 10]]);
const day2 = (beds: Record<string, PatientData>) => [reportRecord(D2, beds)];
const twoDays = (bedId: string, p: PatientData, d2 = D3) => [
  reportRecord(D2, { [bedId]: p }),
  reportRecord(d2, { [bedId]: p }),
];

const projectMonthly = (
  patch: Partial<CudyrReportInput>,
  sources: ArchivedCudyrSupplement[],
  opts: { withContexts?: boolean; withAbsences?: boolean } = {}
) => {
  const input = reportEloisaInput(patch);
  const contexts = opts.withContexts === false ? undefined : buildCudyrNeonatalContexts(input);
  let dataset = applyCudyrMonthlySources(buildCudyrReport(input), sources, contexts);
  if (opts.withAbsences) dataset = applyCudyrMonthlyAbsenceLinks(dataset, sources, contexts);
  return { input, contexts, dataset };
};

const projectDay = (
  beds: Record<string, PatientData>,
  sources: ArchivedCudyrSupplement[],
  extra: Partial<CudyrReportInput> = {},
  opts?: { withContexts?: boolean; withAbsences?: boolean }
) => projectMonthly({ records: day2(beds), ...extra }, sources, opts);

const motherWithCrib = (
  motherPatch: Partial<PatientData>,
  cribPatch: Partial<PatientData>
): PatientData => {
  const bedId = motherPatch.bedId ?? 'H5C1';
  return reportPatient({
    bedId,
    rut: RUT_M,
    biologicalSex: 'Femenino',
    cudyr: undefined,
    ...motherPatch,
    clinicalCrib: reportPatient({
      bedId,
      bedMode: 'Cuna',
      rut: '',
      cudyr: undefined,
      ...cribPatch,
    }),
  });
};

const motherAna = (motherPatch: Partial<PatientData>, cribPatch: Partial<PatientData>) =>
  motherWithCrib(
    {
      patientName: 'Ana Sofía Prueba Ejemplo',
      firstName: 'Ana Sofía',
      lastName: 'Prueba',
      secondLastName: 'Ejemplo',
      ...motherPatch,
    },
    cribPatch
  );

const placement = (
  clinicalEpisodeId: string,
  parentEpisodeId: string,
  bedId: string,
  sourceRun?: string
) => ({
  kind: 'mother' as const,
  clinicalEpisodeId,
  parentEpisodeId,
  bedId,
  effectiveAt: '2026-10-02T12:00:00Z',
  reviewedAt: '2026-10-02T12:00:00Z',
  reviewedBy: 'test',
  ...(sourceRun ? { sourceRun } : {}),
});

const rn = (patch: Partial<PatientData>): PatientData =>
  reportPatient({ bedId: 'NEO1', bedMode: 'Cama', rut: '', cudyr: undefined, ...patch });

const cma = (id: string, name = 'Ana Sofía Prueba', patch: Partial<PatientData> = {}) =>
  reportPatient({
    clinicalEpisodeId: id,
    patientName: name,
    rut: RUT_M,
    location: 'CMA Hospitalizados',
    ...patch,
  });

const cmaMother = (motherId: string, cribId: string, bedId = 'H5C1') =>
  motherWithCrib(
    {
      bedId,
      clinicalEpisodeId: motherId,
      patientName: 'Ana Sofía Prueba',
      location: 'CMA Hospitalizados',
    },
    { clinicalEpisodeId: cribId, patientName: 'Sofía Prueba', rut: RUT_M }
  );

const outageScore = (category: string, adjustmentReason = 'Caída Eloísa') => ({
  cudyr: {
    category,
    source: 'HHR · ajuste administrativo',
    recordedDate: D2,
    adjustmentReason,
    adjustmentEvidence: 'ticket/outage',
  },
});

const byEp = (ds: CudyrReportDataset, id: string) => ds.rows.find(r => r.clinicalEpisodeId === id);
const unlinked = (ds: CudyrReportDataset) =>
  ds.rows.filter(r => r.contextSource === 'eloisa_monthly_report');
const archiveState = (ds: CudyrReportDataset, date = D2) =>
  cudyrArchiveCoverage(ds, new Date(ds.generatedAt)).find(d => d.date === date)?.state;
const absWithOther = (patch: Partial<CudyrReportInput>) =>
  applyCudyrMonthlyAbsenceLinks(buildCudyrReport(reportEloisaInput(patch)), [OTHER_EXCEL]);
const conflictingObs = () => [
  reportObservation({ id: 'c1' }),
  reportObs({ category: 'A1' }, { id: 'c2' }),
];

describe('PR 2 neonatal identity, Eloísa precedence & Astra regression gates', () => {
  it('links mother + nested crib without duplicate, preserves crib scores/author, and verifies idempotently across V1+V2', () => {
    const mother = motherAna(
      { bedId: 'H5C2', clinicalEpisodeId: 'ep-mother' },
      {
        clinicalEpisodeId: 'ep-crib',
        patientName: 'Rn De Ana Prueba Ejemplo',
        firstName: '',
        lastName: '',
        secondLastName: '',
        neonatalMaternalRut: RUT_M,
        neonatalPlacementDecision: placement('ep-crib', 'ep-mother', 'H5C2'),
      }
    );
    const cribObs = reportObs(
      {
        clinicalEpisodeId: 'ep-crib',
        sourceEvaluationId: 'ev-crib',
        category: 'D1',
        dependencyScore: 14,
        riskScore: 4,
        author: 'Matrona Sintética',
        authorId: 'auth-crib',
        recordedAt: '2026-10-03T10:41:00-05:00',
      },
      {
        id: 'obs-crib',
        eventKey: 'ev-crib',
        captureContexts: [
          {
            clinicalEpisodeId: 'ep-crib',
            bedId: 'H5C2',
            section: 'crib',
            bedMode: 'Cuna',
            patientName: 'Rn De Ana Prueba Ejemplo',
            rut: '990012345',
            admissionDate: D2,
            admissionTime: '00:39',
          },
        ],
      }
    );
    const input = reportEloisaInput({ records: day2({ H5C2: mother }), observations: [cribObs] });
    const contexts = buildCudyrNeonatalContexts(input);
    const base = buildCudyrReport(input);
    for (const row of base.rows) expect(row).not.toHaveProperty('neonatalContext');

    const rows: ReportSupplementRow[] = [
      [10, 'ANA PRUEBA EJEMPLO', DOC_M, 'D3'],
      [11, 'RN DE ANA PRUEBA EJEMPLO', DOC_M, 'D1'],
    ];
    const [v1, v2] = [
      sup(rows),
      sup(rows, 'archive-2', '2026-11-03T17:00:00Z', '2026-11-03T18:00:00Z'),
    ];
    const once = applyCudyrMonthlySources(base, [v1], contexts);
    const twice = applyCudyrMonthlySources(base, [v1, v2], contexts);

    expect(once.rows).toHaveLength(2);
    expect(twice.rows).toHaveLength(2);
    expect(unlinked(once)).toHaveLength(0);

    const cribRow = byEp(twice, 'ep-crib')!;
    expect(cribRow.evaluation).toMatchObject({
      category: 'D1',
      dependencyScore: 14,
      riskScore: 4,
      author: 'Matrona Sintética',
      recordedAt: '2026-10-03T10:41:00-05:00',
    });
    expect(cribRow.monthlyEvidence).toMatchObject({
      state: 'found',
      reportId: 'archive-1',
      identityMatch: 'neonatal_provisional_match',
    });
    const verifiedV2 = verifyCudyrMonthlySources(twice, [v2]);
    expect(verifiedV2.unresolved).toBe(0);
    expect(verifiedV2.checks.every(c => !c.needsReview)).toBe(true);
  });

  it('prevents a single Excel application from double-counting across two nights when V1 replaces a timed observation (P1-1)', () => {
    const newborn = rn({
      clinicalEpisodeId: 'ep-rn-shift',
      patientName: 'RN de Ana Prueba Ejemplo',
      neonatalMaternalRut: RUT_M,
    });
    const obsDay3 = reportObs(
      {
        clinicalEpisodeId: 'ep-rn-shift',
        sourceEvaluationId: 'ev-evening',
        category: 'C2',
        recordedAt: '2026-10-03T20:10:00-05:00',
      },
      { id: 'obs-evening', eventKey: 'ev-evening', censusDate: D3, captureContexts: [] }
    );
    const { dataset } = projectMonthly(
      {
        from: D2,
        to: D3,
        records: twoDays('NEO1', newborn),
        observations: [obsDay3],
        captures: [],
      },
      [
        sup([[10, 'RN DE ANA PRUEBA EJEMPLO', DOC_M, 'D3', 3]], 'v1'),
        sup(
          [[10, 'RN DE ANA PRUEBA EJEMPLO', DOC_M, 'C2', 3]],
          'v2',
          '2026-11-03T17:00:00Z',
          '2026-11-03T18:00:00Z'
        ),
      ]
    );
    const rowDay2 = dataset.rows.find(r => r.date === D2)!;
    expect(rowDay2.evaluation).toBeNull();
    expect(rowDay2.monthlyEvidence).toBeUndefined();
    expect(dataset.rows.find(r => r.date === D3)?.monthlyEvidence?.sourceDate).toBe(D3);
  });

  it('enforces bidirectional twin ambiguity even when one twin carries an exact maternal RUN and keeps reprojection idempotent (P1-2, P2-2)', () => {
    const mother = motherWithCrib(
      {
        clinicalEpisodeId: 'ep-mother',
        patientName: 'María Pérez Soto',
        firstName: 'María',
        lastName: 'Pérez',
        secondLastName: 'Soto',
      },
      {
        clinicalEpisodeId: 'ep-twin-1',
        patientName: RN_MARIA,
        rut: RUT_M,
        neonatalMaternalRut: RUT_M,
      }
    );
    const twin2 = rn({
      clinicalEpisodeId: 'ep-twin-2',
      patientName: RN_MARIA,
      neonatalMaternalRut: RUT_M,
    });

    const oneExcel = sup([[10, RN_MARIA, DOC_M, 'C2']]);
    const dir1 = projectDay({ H5C1: mother, NEO1: twin2 }, [oneExcel]);
    expect(byEp(dir1.dataset, 'ep-twin-1')?.evaluation).toBeNull();
    expect(byEp(dir1.dataset, 'ep-twin-2')?.evaluation).toBeNull();
    expect(unlinked(dir1.dataset)).toHaveLength(1);
    expect(
      unlinked(applyCudyrMonthlySources(dir1.dataset, [oneExcel], dir1.contexts))
    ).toHaveLength(1);

    const twoExcel = sup([
      [10, RN_MARIA, DOC_M, 'C2'],
      [11, RN_MARIA, '', 'D1'],
    ]);
    const dir2 = projectDay({ H5C1: mother }, [twoExcel]);
    expect(byEp(dir2.dataset, 'ep-twin-1')?.evaluation).toBeNull();
    expect(unlinked(dir2.dataset)).toHaveLength(2);
  });

  it.each<[string, Partial<PatientData>, string | null]>([
    [
      'sharing mother RUN and first given name (P1-3)',
      { firstName: 'Ana Belén', lastName: 'Prueba', secondLastName: 'Ejemplo', rut: RUT_M },
      'D1',
    ],
    ['with blank census rut linked to mother RUN (R2-P1-2)', { neonatalMaternalRut: RUT_M }, null],
  ])('never attributes a named newborn %s to the mother', (_label, cribExtra, babyCat) => {
    const mother = motherAna(
      { clinicalEpisodeId: 'ep-mother' },
      { clinicalEpisodeId: 'ep-named-baby', patientName: 'Ana Belén Prueba Ejemplo', ...cribExtra }
    );
    const { dataset } = projectDay({ H5C1: mother }, [
      sup([[10, 'Ana Belén Prueba Ejemplo', DOC_M, 'D1']]),
    ]);
    expect(byEp(dataset, 'ep-mother')?.evaluation).toBeNull();
    if (babyCat) expect(byEp(dataset, 'ep-named-baby')?.evaluation?.category).toBe(babyCat);
  });

  it('rejects contradictory placement sourceRun and prevents bare PACIENTE NN from matching named newborns (P1-4)', () => {
    const mother = motherWithCrib(
      { clinicalEpisodeId: 'ep-mother', patientName: 'María Pérez Soto' },
      {
        clinicalEpisodeId: 'ep-crib',
        patientName: 'RN de María Pérez Soto',
        neonatalMaternalRut: RUT_M,
        neonatalPlacementDecision: placement('ep-crib', 'ep-WRONG-MOTHER', 'H5C1', '990077777'),
      }
    );
    const { contexts, dataset } = projectDay({ H5C1: mother }, [
      sup([[10, 'PACIENTE NN', DOC_M, 'C2']]),
    ]);
    const cribCtx = [...contexts!.values()][0]!;
    expect(cribCtx.archivedDocuments.has('990077777')).toBe(false);
    expect(cribCtx.maternalRut).toBeUndefined();
    expect(byEp(dataset, 'ep-crib')?.evaluation).toBeNull();
  });

  it('never infers neonatal absences from exact-identity or episode-timeline blanks (P1-5)', () => {
    const newborn = rn({
      clinicalEpisodeId: 'ep-rn-hosp',
      patientName: 'RN de Ana Prueba',
      rut: RUT_M,
    });
    const { dataset } = projectMonthly(
      { from: D2, to: D3, records: twoDays('NEO1', newborn) },
      [sup([[10, 'RN DE ANA PRUEBA', DOC_M, 'C2', 3]])],
      { withAbsences: true }
    );
    const day3 = dataset.rows.find(r => r.date === D3)!;
    expect(day3.monthlyEvidence).toBeUndefined();
    expect(day3.cudyrStatus).toBe('sin_captura');
  });

  it('retains neonatal context after legacy census episode reconciliation (P1-6)', () => {
    const name = 'Recién Nacido Sin Nombre';
    const legacy = rn({
      clinicalEpisodeId: undefined,
      patientName: name,
      age: '2d',
      rut: RUT_M,
      admissionDate: '2026-10-01',
      admissionTime: '10:00',
    });
    const ctx = {
      clinicalEpisodeId: 'ep-reconciled-rn',
      bedId: 'NEO1',
      section: 'census' as const,
      patientName: name,
      rut: RUT_M,
      admissionDate: '2026-10-01',
      admissionTime: '10:00',
    };
    const obs = reportObs(
      { clinicalEpisodeId: 'ep-reconciled-rn' },
      { captureCensusDate: D2, captureContexts: [ctx] }
    );
    const input = reportInput({
      ...D2_RANGE,
      records: day2({ NEO1: legacy }),
      observations: [obs],
    });
    const dataset = buildCudyrReport(input);
    expect(dataset.rows[0].key).toBe('2026-10-02:episode:ep-reconciled-rn');
    expect(buildCudyrNeonatalContexts(input).get(dataset.rows[0].key)?.isNewborn).toBe(true);
  });

  it.each<[string, () => ReturnType<typeof reportObservation>[]]>([
    ['annulled Eloísa observation', () => [reportObs({ isDeleted: true })]],
    [
      'conflicting Eloísa observations',
      () => [reportObservation({ id: 'obs-a' }), reportObs({ category: 'B1' }, { id: 'obs-b' })],
    ],
  ])('never lets monthly Excel resurrect %s (P1-7)', (_label, buildObs) => {
    const patient = reportPatient({ rut: RUT_M, cudyr: undefined });
    const { dataset } = projectDay(
      { R1: patient },
      [sup([[10, patient.patientName, DOC_M, 'C2']])],
      { observations: buildObs() },
      { withContexts: false }
    );
    expect(dataset.rows[0]).toMatchObject({ evaluation: null, cudyrStatus: 'por_revisar' });
    expect(dataset.rows[0].monthlyEvidence?.state).toBe('conflict');
    expect(archiveState(dataset)).toBe('pending');
  });

  it('preserves twin ordinals in shared extractMaternalNameFromRnLabel so Rayen import cannot rename RN 1 to RN 2 (P1-9)', () => {
    expect(extractMaternalNameFromRnLabel('RN de Ana Pérez')).toBe('Ana Pérez');
    expect(extractMaternalNameFromRnLabel('RN 1 de Ana Pérez')).toBeUndefined();
    expect(extractMaternalNameFromRnLabel('RN 2 de Ana Pérez Soto')).toBeUndefined();
  });

  it('closes archive coverage for a valid outage contingency when the patient is absent from final Excel (P2-3)', () => {
    const patient = reportPatient({
      rut: RUT_M,
      cudyr: undefined,
      evaluationScores: outageScore('B2'),
    });
    const { dataset } = projectDay(
      { R1: patient },
      [OTHER_EXCEL],
      { ...D2_RANGE, captures: [] },
      { withContexts: false, withAbsences: true }
    );
    const own = byEp(dataset, 'synthetic-episode')!;
    expect(own.evaluation).toMatchObject({ category: 'B2', adjustmentReason: 'Caída Eloísa' });
    expect(own.monthlyEvidence?.state).toBe('absent');
    expect(own.cudyrStatus).toBe('registrado');
    expect(archiveState(dataset)).toBe('complete');
  });

  type ExclDay = [string, string, PatientData];
  it.each<[string, ExclDay[], number, number]>([
    [
      'excluded mother + named newborn sharing RUN (P2-4)',
      [[D2, 'H5C1', cmaMother('ep-mother', 'ep-named-crib')]],
      2,
      2,
    ],
    [
      'same adult with two readmissions & same RUN (R2-P2-2)',
      [
        [D2, 'CMA1', cma('ep-stay-1')],
        [D3, 'CMA1', cma('ep-stay-2')],
      ],
      2,
      1,
    ],
    [
      'combined mother readmission + newborn sharing RUN (R3 #5)',
      [
        [D2, 'CMA1', cmaMother('ep-m-1', 'ep-b-1', 'CMA1')],
        [D3, 'CMA1', cma('ep-m-2')],
      ],
      3,
      2,
    ],
    [
      'adult name correction across excluded days (Greptile P2 #3)',
      [
        [D2, 'CMA1', cma('ep-adult-1', 'Ana Prueba')],
        [D3, 'CMA1', cma('ep-adult-1')],
        [D4, 'CMA1', cma('ep-adult-2')],
      ],
      3,
      1,
    ],
  ])('deduplicates exclusion summary accurately: %s', (_label, entries, patientDays, patients) => {
    const records = entries.map(([date, bed, p]) => reportRecord(date, { [bed]: p }));
    const base = buildCudyrReport(
      confirmedReportInput({ from: entries[0][0], to: entries[entries.length - 1][0], records })
    );
    expect(cudyrExclusionSummary(base.rows)).toMatchObject({ patientDays, patients });
  });

  it.each<[string, string | undefined]>([
    ['both twins have episode IDs (R2-P1-1)', 'ep-t2'],
    ['legacy second twin lacks clinicalEpisodeId (R3 #1)', undefined],
  ])('keeps timed single twin ambiguous when %s', (_label, secondId) => {
    const twin = (clinicalEpisodeId: string | undefined, bedId: string) =>
      rn({
        bedId,
        clinicalEpisodeId,
        patientName: 'RN de María Pérez Soto',
        neonatalMaternalRut: RUT_M,
      });
    const twin1Obs = reportObs(
      { clinicalEpisodeId: 'ep-t1', sourceEvaluationId: 'ev-t1', category: 'C2' },
      { id: 'obs-t1', eventKey: 'ev-t1', captureContexts: [] }
    );
    const { dataset } = projectDay(
      { NEO1: twin('ep-t1', 'NEO1'), NEO2: twin(secondId, 'NEO2') },
      [sup([[10, RN_MARIA, DOC_M, 'C2']])],
      { observations: [twin1Obs] }
    );
    expect(byEp(dataset, 'ep-t1')?.monthlyEvidence).toBeUndefined();
    expect(unlinked(dataset)).toHaveLength(1);
  });

  it('blocks generic RN placeholders with empty or punctuation-only "-" documents in projection and V2 verification (R2-P1-3, R3 #2)', () => {
    const placeholder = rn({
      bedMode: 'Cuna',
      clinicalEpisodeId: 'ep-rn-empty',
      patientName: 'RN',
    });
    const dashExcel = sup(
      [[10, 'RN', '-', 'C2']],
      'archive-dash',
      '2026-11-03T17:00:00Z',
      '2026-11-03T18:00:00Z'
    );
    for (const source of [sup([[10, 'RN', '', 'C2']]), dashExcel]) {
      const { dataset } = projectDay({ NEO1: placeholder }, [source]);
      expect(byEp(dataset, 'ep-rn-empty')?.evaluation).toBeNull();
    }

    const rnMat = rn({
      bedMode: 'Cuna',
      clinicalEpisodeId: 'ep-rn-maternal',
      patientName: 'RN',
      neonatalMaternalRut: RUT_M,
    });
    const { dataset: projected } = projectDay({ NEO1: rnMat }, [sup([[10, 'RN', DOC_M, 'C2']])]);
    expect(verifyCudyrMonthlySources(projected, [dashExcel]).unresolved).toBeGreaterThan(0);
  });

  it('retains neonatal context on continuity-bridged newborns and never infers absence (R2-P1-4)', () => {
    const baby = rn({
      clinicalEpisodeId: 'ep-cont-rn',
      patientName: 'Sofía Prueba',
      age: '3d',
      rut: RUT_M,
      admissionDate: '2026-10-01',
      admissionTime: '10:00',
    });
    const contInput = reportEloisaInput({
      from: D2,
      to: D4,
      coverage: reportCoverage([D2, D3, D4], { [D3]: 'sin_censo' }),
      records: twoDays('NEO1', baby, D4),
    });
    const withCont = applyCudyrCensusContinuity(buildCudyrReport(contInput));
    const contexts = extendCudyrNeonatalContextsForContinuity(
      withCont.rows,
      buildCudyrNeonatalContexts(contInput)
    );
    const contRow = withCont.rows.find(r => r.contextSource === 'hhr_census_continuity')!;
    expect(contexts.get(contRow.key)?.isNewborn).toBe(true);
    const afterAbs = applyCudyrMonthlyAbsenceLinks(withCont, [OTHER_EXCEL], contexts);
    expect(afterAbs.rows.find(r => r.key === contRow.key)?.monthlyEvidence).toBeUndefined();
  });

  it.each<[string, string, boolean]>([
    ['2-day range (R2-P1-5)', D3, true],
    ['truncated 1-day range ending on day 2 (R3 #3)', D2, false],
  ])(
    'prevents annulled evening observation on day 3 from spilling onto day 2 in %s',
    (_label, to, includeDay3) => {
      const adult = reportPatient({ rut: RUT_M, cudyr: undefined });
      const annulledEvening = reportObs(
        { isDeleted: true, recordedAt: '2026-10-03T20:15:00-05:00' },
        { id: 'obs-annulled-ev', eventKey: 'ev-annulled', censusDate: D3, captureContexts: [] }
      );
      const { dataset } = projectMonthly(
        {
          from: D2,
          to,
          records: includeDay3 ? twoDays('R1', adult) : day2({ R1: adult }),
          observations: [annulledEvening],
        },
        [sup([[10, adult.patientName, DOC_M, 'C2', 3]])],
        { withContexts: false }
      );
      expect(dataset.rows.find(r => r.date === D2)?.evaluation).toBeNull();
      if (includeDay3) {
        expect(dataset.rows.find(r => r.date === D3)?.cudyrStatus).toBe('por_revisar');
      }
    }
  );

  it('keeps conflicting observations por_revisar when omitted from Excel and pending in archive coverage with receipt (R2-P1-5, R3 #4)', () => {
    const base = {
      ...D2_RANGE,
      records: day2({ R1: reportPatient({ rut: RUT_M, cudyr: undefined }) }),
      observations: conflictingObs(),
    };
    const afterAbs = absWithOther(base);
    expect(afterAbs.rows[0].cudyrStatus).toBe('por_revisar');
    expect(afterAbs.rows[0].monthlyEvidence).toBeUndefined();

    const withReceipt = buildCudyrReport(
      reportEloisaInput({
        ...base,
        captures: [reportCap({ totalEvaluations: 0 }, { observationIds: [] })],
      })
    );
    expect(archiveState(withReceipt)).toBe('pending');
  });

  it('keeps monthlyEvidence undefined for excluded patient with outage contingency omitted from Excel (R2-P1-6)', () => {
    const excluded = cma('synthetic-episode', 'Paciente Sintético', {
      bedId: 'CMA1',
      cudyr: undefined,
      evaluationScores: outageScore('B2'),
    });
    const afterAbs = absWithOther({ ...D2_RANGE, records: day2({ CMA1: excluded }) });
    expect(afterAbs.rows[0].eligibility).toBe('no_elegible');
    expect(afterAbs.rows[0].monthlyEvidence).toBeUndefined();
  });

  it('lets live Eloísa observations prevail over admin contingencies under eloisa_only without resurrecting deleted observations', () => {
    const patient = reportPatient({ evaluationScores: outageScore('A1', 'Caída temporal Eloísa') });
    const run = (patch: Partial<CudyrReportInput>) =>
      buildCudyrReport(
        reportInput({ sourcePolicy: 'eloisa_only', records: day2({ R1: patient }), ...patch })
      ).rows[0];

    expect(
      run({ observations: [reportObservation()], captures: [reportCapture()] }).evaluation
    ).toMatchObject({ category: 'C2', source: 'Eloísa · Gestión de Camas' });
    expect(run({ observations: [reportObs({ isDeleted: true })] }).evaluation).toBeNull();

    const duringOutage = run({ observations: [] });
    expect(duringOutage.evaluation).toMatchObject({
      category: 'A1',
      source: 'HHR · ajuste administrativo',
      adjustmentReason: 'Caída temporal Eloísa',
    });
    // Preserves PR 1 exact warning text for historical v2 fingerprint compatibility (P1-10).
    expect(duringOutage.warnings).toContain('Ajuste administrativo HHR aplicado.');
  });

  it('omits dangling separator on optional-note exclusions and writes "al menos 8 horas" in essential workbook', async () => {
    const data = buildCudyrReport(
      confirmedReportInput({
        exclusions: [
          {
            id: 'a'.repeat(64),
            date: D2,
            clinicalEpisodeId: 'synthetic-episode',
            revision: 1,
            operationId: '00000000-0000-4000-8000-000000000001',
            reason: 'discharged_before_cutoff',
            note: '',
            source: 'manual',
            updatedAt: '2026-10-03T12:00:00Z',
            updatedBy: { uid: 'u1', name: 'Revisor', email: 'r@example.com', role: 'admin' },
          },
        ],
      })
    );
    expect(data.rows[0]).toMatchObject({
      eligibility: 'no_elegible',
      eligibilityReason: 'Alta médica antes del corte (01:00)',
    });
    expect(data.rows[0].eligibilityReason.endsWith(': ')).toBe(false);

    const { workbook } = await buildCudyrEssentialWorkbook(data);
    const cellA25 = String(workbook.getWorksheet('Resumen CUDYR Mensual')!.getCell('A25').value);
    expect(cellA25).toContain('al menos 8 horas');
    expect(cellA25).not.toContain('más de 8 horas');
  });

  it('freezes synthetic adult and neonatal v2 day fingerprints without leaking transient context', async () => {
    const adultInput = confirmedReportInput({
      ...D2_RANGE,
      generatedAt: '2026-10-05T15:00:00Z',
      coverage: reportCoverage([D2]),
      records: day2({
        R1: reportPatient({
          rut: RUT_M,
          clinicalCrib: reportPatient({
            bedId: 'R1',
            bedMode: 'Cuna',
            clinicalEpisodeId: 'ep-crib-frozen',
            patientName: 'Rn De Paciente Sintético',
            rut: '',
          }),
        }),
      }),
    });
    const dataset = buildCudyrReport(adultInput);
    const hashBefore = await cudyrDayFingerprint(dataset, D2);
    expect(buildCudyrNeonatalContexts(adultInput).size).toBe(1);
    expect(await cudyrDayFingerprint(dataset, D2)).toBe(hashBefore);
    expect(hashBefore).toMatch(/^[a-f0-9]{64}$/);
  });

  it('rejects later archive provisional confirmation when documents conflict (Greptile P2 #2)', () => {
    const provisionalRn = rn({
      bedMode: 'Cuna',
      clinicalEpisodeId: 'ep-rn-prov',
      patientName: 'RN',
      rut: '25.111.222-3',
    });
    const { dataset: projected } = projectDay({ NEO1: provisionalRn }, [
      sup([[10, 'RN', '25.111.222-3', 'D1']], 'archive-first'),
    ]);
    const rnRow = byEp(projected, 'ep-rn-prov')!;
    rnRow.monthlyEvidence = {
      ...rnRow.monthlyEvidence!,
      identityMatch: 'neonatal_provisional_match',
      sourcePatientName: 'RN',
    };
    const verification = verifyCudyrMonthlySources(projected, [
      sup([[12, 'RN', '99.999.999-9', 'D1']], 'archive-conflict'),
    ]);
    expect(verification.checks.find(c => c.key === 'archive-conflict:12:3')?.needsReview).toBe(
      true
    );
  });
});
