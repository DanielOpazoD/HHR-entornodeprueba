import { describe, expect, it } from 'vitest';
import { extractMaternalNameFromRnLabel } from '@/domain/patient/neonatalIdentityPrimitives';
import { buildCudyrReport } from '@/services/cudyr/cudyrReportModel';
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
import { supplementRequest } from '@/tests/fixtures/cudyrSupplementFixture';
import type { ArchivedCudyrSupplement } from '@/services/cudyr/cudyrSupplementService';
import {
  confirmedReportInput,
  reportCapture,
  reportInput,
  reportObservation,
  reportPatient,
  reportRecord,
} from './reportFixtures';

const makeSource = (
  patients: Array<{
    sourceRow: number;
    patientName: string;
    document: string;
    category: string | null;
    sourceDay?: number;
  }>,
  id = 'archive-1',
  observedAt = '2026-11-02T17:00:00Z',
  importedAt = '2026-11-02T18:00:00Z'
): ArchivedCudyrSupplement => {
  const baseReport = supplementRequest().report;
  const template = baseReport.patients[0]!;
  return {
    id,
    bytesVerified: true,
    month: '2026-10',
    importedAt,
    capture: { source: 'extension_monthly_report', observedAt },
    report: {
      ...baseReport,
      patients: patients.map((item, idx) => ({
        ...template,
        sourceRow: item.sourceRow,
        ordinal: idx + 1,
        patientName: item.patientName,
        document: item.document,
        days: template.days.map(day => {
          const target = item.sourceDay ?? 3;
          const match = day.sourceDay === target && item.category !== null;
          return {
            ...day,
            category: match ? item.category : null,
            originalValue: match ? item.category! : '',
            state: match ? 'category' : 'blank',
          };
        }),
      })),
    },
  } as ArchivedCudyrSupplement;
};

describe('PR 2 neonatal identity, Eloísa precedence & Astra regression gates', () => {
  it('links mother + nested crib without duplicate, preserves crib scores/author, and verifies idempotently across V1+V2', () => {
    const mother = reportPatient({
      bedId: 'H5C2',
      clinicalEpisodeId: 'ep-mother',
      patientName: 'Ana Sofía Prueba Ejemplo',
      firstName: 'Ana Sofía',
      lastName: 'Prueba',
      secondLastName: 'Ejemplo',
      rut: '11.111.111-1',
      documentType: 'RUT',
      biologicalSex: 'Femenino',
      cudyr: undefined,
      clinicalCrib: reportPatient({
        bedId: 'H5C2',
        bedMode: 'Cuna',
        clinicalEpisodeId: 'ep-crib',
        patientName: 'Rn De Ana Prueba Ejemplo',
        firstName: '',
        lastName: '',
        secondLastName: '',
        rut: '',
        documentType: 'RUT',
        neonatalMaternalRut: '11.111.111-1',
        neonatalPlacementDecision: {
          kind: 'mother',
          clinicalEpisodeId: 'ep-crib',
          parentEpisodeId: 'ep-mother',
          bedId: 'H5C2',
          effectiveAt: '2026-10-02T12:00:00Z',
          reviewedAt: '2026-10-02T12:00:00Z',
          reviewedBy: 'test',
        },
        cudyr: undefined,
      }),
    });

    const cribObs = reportObservation({
      id: 'obs-crib',
      eventKey: 'ev-crib',
      censusDate: '2026-10-02',
      evaluation: {
        ...reportObservation().evaluation,
        clinicalEpisodeId: 'ep-crib',
        sourceEvaluationId: 'ev-crib',
        category: 'D1',
        dependencyScore: 14,
        riskScore: 4,
        author: 'Matrona Sintética',
        authorId: 'auth-crib',
        recordedAt: '2026-10-03T10:41:00-05:00',
      },
      captureContexts: [
        {
          clinicalEpisodeId: 'ep-crib',
          bedId: 'H5C2',
          section: 'crib',
          bedMode: 'Cuna',
          patientName: 'Rn De Ana Prueba Ejemplo',
          rut: '990012345',
          admissionDate: '2026-10-02',
          admissionTime: '00:39',
        },
      ],
    });

    // generatedAt is strictly after BOTH archive V1 and archive V2 so V2 is actually processed.
    const input = confirmedReportInput({
      generatedAt: '2026-11-04T20:00:00Z',
      sourcePolicy: 'eloisa_only',
      records: [reportRecord('2026-10-02', { H5C2: mother })],
      observations: [cribObs],
    });
    const neonatalContexts = buildCudyrNeonatalContexts(input);
    const base = buildCudyrReport(input);
    for (const row of base.rows) {
      expect(row).not.toHaveProperty('neonatalContext');
    }

    const sourceV1 = makeSource([
      { sourceRow: 10, patientName: 'ANA PRUEBA EJEMPLO', document: '11111111-1', category: 'D3' },
      {
        sourceRow: 11,
        patientName: 'RN DE ANA PRUEBA EJEMPLO',
        document: '11111111-1',
        category: 'D1',
      },
    ]);
    const sourceV2 = makeSource(
      [
        {
          sourceRow: 10,
          patientName: 'ANA PRUEBA EJEMPLO',
          document: '11111111-1',
          category: 'D3',
        },
        {
          sourceRow: 11,
          patientName: 'RN DE ANA PRUEBA EJEMPLO',
          document: '11111111-1',
          category: 'D1',
        },
      ],
      'archive-2',
      '2026-11-03T17:00:00Z',
      '2026-11-03T18:00:00Z'
    );

    const once = applyCudyrMonthlySources(base, [sourceV1], neonatalContexts);
    const twice = applyCudyrMonthlySources(base, [sourceV1, sourceV2], neonatalContexts);

    expect(once.rows).toHaveLength(2);
    expect(twice.rows).toHaveLength(2);
    expect(once.rows.some(r => r.contextSource === 'eloisa_monthly_report')).toBe(false);

    const cribRow = twice.rows.find(r => r.clinicalEpisodeId === 'ep-crib')!;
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
    // Subsequent identical archive V2 must verify cleanly with ZERO unresolved checks total (R2-P2-1).
    const verifiedV2 = verifyCudyrMonthlySources(twice, [sourceV2]);
    expect(verifiedV2.unresolved).toBe(0);
    expect(verifiedV2.checks.every(c => !c.needsReview)).toBe(true);
  });

  it('prevents a single Excel application from double-counting across two nights when V1 replaces a timed observation (P1-1)', () => {
    const newbornDay2 = reportPatient({
      bedId: 'NEO1',
      bedMode: 'Cama',
      clinicalEpisodeId: 'ep-rn-shift',
      patientName: 'RN de Ana Prueba Ejemplo',
      rut: '',
      neonatalMaternalRut: '11.111.111-1',
      cudyr: undefined,
    });
    const newbornDay3 = reportPatient({
      bedId: 'NEO1',
      bedMode: 'Cama',
      clinicalEpisodeId: 'ep-rn-shift',
      patientName: 'RN de Ana Prueba Ejemplo',
      rut: '',
      neonatalMaternalRut: '11.111.111-1',
      cudyr: undefined,
    });
    // Unverified evening observation on 2026-10-03 (sourceDate 2026-10-03, no complete capture).
    const obsDay3 = reportObservation({
      id: 'obs-evening',
      eventKey: 'ev-evening',
      censusDate: '2026-10-03',
      evaluation: {
        ...reportObservation().evaluation,
        clinicalEpisodeId: 'ep-rn-shift',
        sourceEvaluationId: 'ev-evening',
        category: 'C2',
        recordedAt: '2026-10-03T20:10:00-05:00',
      },
      captureContexts: [],
    });

    const input = confirmedReportInput({
      from: '2026-10-02',
      to: '2026-10-03',
      generatedAt: '2026-11-04T20:00:00Z',
      sourcePolicy: 'eloisa_only',
      records: [
        reportRecord('2026-10-02', { NEO1: newbornDay2 }),
        reportRecord('2026-10-03', { NEO1: newbornDay3 }),
      ],
      observations: [obsDay3],
      captures: [],
    });
    const contexts = buildCudyrNeonatalContexts(input);
    const base = buildCudyrReport(input);
    const v1 = makeSource(
      [
        {
          sourceRow: 10,
          patientName: 'RN DE ANA PRUEBA EJEMPLO',
          document: '11111111-1',
          category: 'D3',
          sourceDay: 3,
        },
      ],
      'v1',
      '2026-11-02T17:00:00Z',
      '2026-11-02T18:00:00Z'
    );
    const v2 = makeSource(
      [
        {
          sourceRow: 10,
          patientName: 'RN DE ANA PRUEBA EJEMPLO',
          document: '11111111-1',
          category: 'C2',
          sourceDay: 3,
        },
      ],
      'v2',
      '2026-11-03T17:00:00Z',
      '2026-11-03T18:00:00Z'
    );

    const out = applyCudyrMonthlySources(base, [v1, v2], contexts);
    const rowDay2 = out.rows.find(r => r.date === '2026-10-02')!;
    const rowDay3 = out.rows.find(r => r.date === '2026-10-03')!;
    // Day 2 must NOT receive the single 2026-10-03 Excel application.
    expect(rowDay2.evaluation).toBeNull();
    expect(rowDay2.monthlyEvidence).toBeUndefined();
    expect(rowDay3.monthlyEvidence?.sourceDate).toBe('2026-10-03');
  });

  it('enforces bidirectional twin ambiguity even when one twin carries an exact maternal RUN and keeps reprojection idempotent (P1-2, P2-2)', () => {
    const mother = reportPatient({
      bedId: 'H5C1',
      clinicalEpisodeId: 'ep-mother',
      patientName: 'María Pérez Soto',
      firstName: 'María',
      lastName: 'Pérez',
      secondLastName: 'Soto',
      rut: '11.111.111-1',
      biologicalSex: 'Femenino',
      cudyr: undefined,
      clinicalCrib: reportPatient({
        bedId: 'H5C1',
        bedMode: 'Cuna',
        clinicalEpisodeId: 'ep-twin-1',
        patientName: 'RN DE MARIA PEREZ SOTO',
        rut: '11.111.111-1', // Exact maternal RUN match on twin 1!
        neonatalMaternalRut: '11.111.111-1',
        cudyr: undefined,
      }),
    });
    const twin2 = reportPatient({
      bedId: 'NEO1',
      bedMode: 'Cama',
      clinicalEpisodeId: 'ep-twin-2',
      patientName: 'RN DE MARIA PEREZ SOTO',
      rut: '', // Empty document on twin 2!
      neonatalMaternalRut: '11.111.111-1',
      cudyr: undefined,
    });

    // Direction 1: 2 census twins (1 with maternal RUN, 1 blank) vs 1 Excel row with maternal RUN.
    const twoCensusInput = confirmedReportInput({
      generatedAt: '2026-11-04T20:00:00Z',
      sourcePolicy: 'eloisa_only',
      records: [reportRecord('2026-10-02', { H5C1: mother, NEO1: twin2 })],
    });
    const twoCensusContexts = buildCudyrNeonatalContexts(twoCensusInput);
    const twoCensusBase = buildCudyrReport(twoCensusInput);
    const oneExcel = makeSource([
      {
        sourceRow: 10,
        patientName: 'RN DE MARIA PEREZ SOTO',
        document: '11111111-1',
        category: 'C2',
      },
    ]);
    const dir1 = applyCudyrMonthlySources(twoCensusBase, [oneExcel], twoCensusContexts);
    expect(dir1.rows.find(r => r.clinicalEpisodeId === 'ep-twin-1')?.evaluation).toBeNull();
    expect(dir1.rows.find(r => r.clinicalEpisodeId === 'ep-twin-2')?.evaluation).toBeNull();
    expect(dir1.rows.filter(r => r.contextSource === 'eloisa_monthly_report')).toHaveLength(1);
    // Repeated projection must not duplicate the unlinked ambiguous row (P2-2).
    const dir1Again = applyCudyrMonthlySources(dir1, [oneExcel], twoCensusContexts);
    expect(dir1Again.rows.filter(r => r.contextSource === 'eloisa_monthly_report')).toHaveLength(1);

    // Direction 2: 1 census newborn with maternal RUN vs 2 Excel rows (1 with maternal RUN, 1 blank).
    const oneCensusInput = confirmedReportInput({
      generatedAt: '2026-11-04T20:00:00Z',
      sourcePolicy: 'eloisa_only',
      records: [reportRecord('2026-10-02', { H5C1: mother })],
    });
    const oneCensusBase = buildCudyrReport(oneCensusInput);
    const twoExcel = makeSource([
      {
        sourceRow: 10,
        patientName: 'RN DE MARIA PEREZ SOTO',
        document: '11111111-1',
        category: 'C2',
      },
      { sourceRow: 11, patientName: 'RN DE MARIA PEREZ SOTO', document: '', category: 'D1' },
    ]);
    const dir2 = applyCudyrMonthlySources(
      oneCensusBase,
      [twoExcel],
      buildCudyrNeonatalContexts(oneCensusInput)
    );
    expect(dir2.rows.find(r => r.clinicalEpisodeId === 'ep-twin-1')?.evaluation).toBeNull();
    expect(dir2.rows.filter(r => r.contextSource === 'eloisa_monthly_report')).toHaveLength(2);
  });

  it('never attributes a named newborn sharing mother RUN and first given name to the mother (P1-3)', () => {
    const mother = reportPatient({
      bedId: 'H5C1',
      clinicalEpisodeId: 'ep-mother',
      patientName: 'Ana Sofía Prueba Ejemplo',
      firstName: 'Ana Sofía',
      lastName: 'Prueba',
      secondLastName: 'Ejemplo',
      rut: '11.111.111-1',
      biologicalSex: 'Femenino',
      cudyr: undefined,
      clinicalCrib: reportPatient({
        bedId: 'H5C1',
        bedMode: 'Cuna',
        clinicalEpisodeId: 'ep-named-baby',
        patientName: 'Ana Belén Prueba Ejemplo',
        firstName: 'Ana Belén',
        lastName: 'Prueba',
        secondLastName: 'Ejemplo',
        rut: '11.111.111-1',
        cudyr: undefined,
      }),
    });
    const input = confirmedReportInput({
      generatedAt: '2026-11-04T20:00:00Z',
      sourcePolicy: 'eloisa_only',
      records: [reportRecord('2026-10-02', { H5C1: mother })],
    });
    const source = makeSource([
      {
        sourceRow: 10,
        patientName: 'Ana Belén Prueba Ejemplo',
        document: '11111111-1',
        category: 'D1',
      },
    ]);
    const out = applyCudyrMonthlySources(
      buildCudyrReport(input),
      [source],
      buildCudyrNeonatalContexts(input)
    );
    expect(out.rows.find(r => r.clinicalEpisodeId === 'ep-mother')?.evaluation).toBeNull();
    expect(out.rows.find(r => r.clinicalEpisodeId === 'ep-named-baby')?.evaluation?.category).toBe(
      'D1'
    );
  });

  it('rejects contradictory placement sourceRun and prevents bare PACIENTE NN from matching named newborns (P1-4)', () => {
    const mother = reportPatient({
      bedId: 'H5C1',
      clinicalEpisodeId: 'ep-mother',
      patientName: 'María Pérez Soto',
      rut: '11.111.111-1',
      biologicalSex: 'Femenino',
      cudyr: undefined,
      clinicalCrib: reportPatient({
        bedId: 'H5C1',
        bedMode: 'Cuna',
        clinicalEpisodeId: 'ep-crib',
        patientName: 'RN de María Pérez Soto',
        rut: '',
        neonatalMaternalRut: '11.111.111-1',
        neonatalPlacementDecision: {
          kind: 'mother',
          clinicalEpisodeId: 'ep-crib',
          parentEpisodeId: 'ep-WRONG-MOTHER',
          bedId: 'H5C1',
          effectiveAt: '2026-10-02T12:00:00Z',
          reviewedAt: '2026-10-02T12:00:00Z',
          reviewedBy: 'test',
          sourceRun: '990077777',
        },
        cudyr: undefined,
      }),
    });
    const input = confirmedReportInput({
      generatedAt: '2026-11-04T20:00:00Z',
      sourcePolicy: 'eloisa_only',
      records: [reportRecord('2026-10-02', { H5C1: mother })],
    });
    const contexts = buildCudyrNeonatalContexts(input);
    const cribCtx = [...contexts.values()][0]!;
    expect(cribCtx.archivedDocuments.has('990077777')).toBe(false);
    expect(cribCtx.maternalRut).toBeUndefined();

    const base = buildCudyrReport(input);
    const bareNn = makeSource([
      { sourceRow: 10, patientName: 'PACIENTE NN', document: '11111111-1', category: 'C2' },
    ]);
    const out = applyCudyrMonthlySources(base, [bareNn], contexts);
    expect(out.rows.find(r => r.clinicalEpisodeId === 'ep-crib')?.evaluation).toBeNull();
  });

  it('never infers neonatal absences from exact-identity or episode-timeline blanks (P1-5)', () => {
    const newborn = reportPatient({
      bedId: 'NEO1',
      bedMode: 'Cama',
      clinicalEpisodeId: 'ep-rn-hosp',
      patientName: 'RN de Ana Prueba',
      rut: '11.111.111-1',
      cudyr: undefined,
    });
    const input = confirmedReportInput({
      from: '2026-10-02',
      to: '2026-10-03',
      generatedAt: '2026-11-04T20:00:00Z',
      sourcePolicy: 'eloisa_only',
      records: [
        reportRecord('2026-10-02', { NEO1: newborn }),
        reportRecord('2026-10-03', { NEO1: newborn }),
      ],
    });
    const contexts = buildCudyrNeonatalContexts(input);
    const base = buildCudyrReport(input);
    // Positive on sourceDay 3 (night 2026-10-02), blank on sourceDay 4 (night 2026-10-03).
    const source = makeSource([
      {
        sourceRow: 10,
        patientName: 'RN DE ANA PRUEBA',
        document: '11111111-1',
        category: 'C2',
        sourceDay: 3,
      },
    ]);
    const projected = applyCudyrMonthlySources(base, [source], contexts);
    const afterAbsences = applyCudyrMonthlyAbsenceLinks(projected, [source], contexts);
    const day3 = afterAbsences.rows.find(r => r.date === '2026-10-03')!;
    expect(day3.monthlyEvidence).toBeUndefined();
    expect(day3.cudyrStatus).toBe('sin_captura');
  });

  it('retains neonatal context after legacy census episode reconciliation (P1-6)', () => {
    const legacyNewborn = reportPatient({
      bedId: 'NEO1',
      bedMode: 'Cama',
      clinicalEpisodeId: undefined,
      patientName: 'Recién Nacido Sin Nombre',
      age: '2d',
      rut: '11.111.111-1',
      admissionDate: '2026-10-01',
      admissionTime: '10:00',
      cudyr: undefined,
    });
    const obs = reportObservation({
      censusDate: '2026-10-02',
      captureCensusDate: '2026-10-02',
      evaluation: { ...reportObservation().evaluation, clinicalEpisodeId: 'ep-reconciled-rn' },
      captureContexts: [
        {
          clinicalEpisodeId: 'ep-reconciled-rn',
          bedId: 'NEO1',
          section: 'census',
          patientName: 'Recién Nacido Sin Nombre',
          rut: '11.111.111-1',
          admissionDate: '2026-10-01',
          admissionTime: '10:00',
        },
      ],
    });
    const input = reportInput({
      from: '2026-10-02',
      to: '2026-10-02',
      records: [reportRecord('2026-10-02', { NEO1: legacyNewborn })],
      observations: [obs],
    });
    const dataset = buildCudyrReport(input);
    const contexts = buildCudyrNeonatalContexts(input);
    expect(dataset.rows[0].key).toBe('2026-10-02:episode:ep-reconciled-rn');
    expect(contexts.get(dataset.rows[0].key)?.isNewborn).toBe(true);
  });

  it('never lets monthly Excel resurrect annulled or conflicting Eloísa observations (P1-7)', () => {
    const patient = reportPatient({ rut: '11.111.111-1', cudyr: undefined });
    const deletedObs = reportObservation({
      evaluation: { ...reportObservation().evaluation, isDeleted: true },
    });
    const conflictObs1 = reportObservation({ id: 'obs-a' });
    const conflictObs2 = reportObservation({
      id: 'obs-b',
      evaluation: { ...reportObservation().evaluation, category: 'B1' },
    });
    const excel = makeSource([
      { sourceRow: 10, patientName: patient.patientName, document: '11111111-1', category: 'C2' },
    ]);

    for (const observations of [[deletedObs], [conflictObs1, conflictObs2]]) {
      const base = buildCudyrReport(
        confirmedReportInput({
          generatedAt: '2026-11-04T20:00:00Z',
          sourcePolicy: 'eloisa_only',
          records: [reportRecord('2026-10-02', { R1: patient })],
          observations,
        })
      );
      const out = applyCudyrMonthlySources(base, [excel]);
      expect(out.rows[0].evaluation).toBeNull();
      expect(out.rows[0].cudyrStatus).toBe('por_revisar');
      expect(out.rows[0].monthlyEvidence?.state).toBe('conflict');
      expect(
        cudyrArchiveCoverage(out, new Date(out.generatedAt)).find(d => d.date === '2026-10-02')
          ?.state
      ).toBe('pending');
    }
  });

  it('preserves twin ordinals in shared extractMaternalNameFromRnLabel so Rayen import cannot rename RN 1 to RN 2 (P1-9)', () => {
    expect(extractMaternalNameFromRnLabel('RN de Ana Pérez')).toBe('Ana Pérez');
    expect(extractMaternalNameFromRnLabel('RN 1 de Ana Pérez')).toBeUndefined();
    expect(extractMaternalNameFromRnLabel('RN 2 de Ana Pérez Soto')).toBeUndefined();
  });

  it('closes archive coverage for a valid outage contingency when the patient is absent from final Excel (P2-3)', () => {
    const patient = reportPatient({
      rut: '11.111.111-1',
      cudyr: undefined,
      evaluationScores: {
        cudyr: {
          category: 'B2',
          source: 'HHR · ajuste administrativo',
          recordedDate: '2026-10-02',
          adjustmentReason: 'Caída Eloísa',
          adjustmentEvidence: 'ticket/outage',
        },
      },
    });
    const base = buildCudyrReport(
      confirmedReportInput({
        from: '2026-10-02',
        to: '2026-10-02',
        generatedAt: '2026-11-04T20:00:00Z',
        sourcePolicy: 'eloisa_only',
        records: [reportRecord('2026-10-02', { R1: patient })],
        captures: [],
      })
    );
    const otherOnlyExcel = makeSource([
      {
        sourceRow: 10,
        patientName: 'Otra Persona',
        document: '22222222-2',
        category: 'D1',
        sourceDay: 10,
      },
    ]);
    const projected = applyCudyrMonthlySources(base, [otherOnlyExcel]);
    const afterAbsences = applyCudyrMonthlyAbsenceLinks(projected, [otherOnlyExcel]);
    const own = afterAbsences.rows.find(r => r.clinicalEpisodeId === 'synthetic-episode')!;
    expect(own.evaluation).toMatchObject({
      category: 'B2',
      adjustmentReason: 'Caída Eloísa',
    });
    expect(own.monthlyEvidence?.state).toBe('absent');
    expect(own.cudyrStatus).toBe('registrado');
    expect(
      cudyrArchiveCoverage(afterAbsences, new Date(afterAbsences.generatedAt)).find(
        d => d.date === '2026-10-02'
      )?.state
    ).toBe('complete');
  });

  it('does not merge excluded mother and context-only named newborn sharing maternal RUN in exclusion summary (P2-4)', () => {
    const base = buildCudyrReport(
      confirmedReportInput({
        records: [
          reportRecord('2026-10-02', {
            H5C1: reportPatient({
              clinicalEpisodeId: 'ep-mother',
              patientName: 'Ana Sofía Prueba',
              rut: '11.111.111-1',
              location: 'CMA Hospitalizados',
              clinicalCrib: reportPatient({
                bedId: 'H5C1',
                bedMode: 'Cuna',
                clinicalEpisodeId: 'ep-named-crib',
                patientName: 'Sofía Prueba',
                rut: '11.111.111-1',
              }),
            }),
          }),
        ],
      })
    );
    const summary = cudyrExclusionSummary(base.rows);
    expect(summary.patientDays).toBe(2);
    expect(summary.patients).toBe(2);

    // Same adult with two readmissions & same RUN still counts as 1 patient (R2-P2-2).
    const readmittedAdult = buildCudyrReport(
      confirmedReportInput({
        from: '2026-10-02',
        to: '2026-10-03',
        records: [
          reportRecord('2026-10-02', {
            CMA1: reportPatient({
              clinicalEpisodeId: 'ep-stay-1',
              patientName: 'Ana Sofía Prueba',
              rut: '11.111.111-1',
              location: 'CMA Hospitalizados',
            }),
          }),
          reportRecord('2026-10-03', {
            CMA1: reportPatient({
              clinicalEpisodeId: 'ep-stay-2',
              patientName: 'Ana Sofía Prueba',
              rut: '11.111.111-1',
              location: 'CMA Hospitalizados',
            }),
          }),
        ],
      })
    );
    const adultSummary = cudyrExclusionSummary(readmittedAdult.rows);
    expect(adultSummary.patientDays).toBe(2);
    expect(adultSummary.patients).toBe(1);
  });

  it('guards R2 edge cases: timed single twin, blank-doc named newborn, empty-doc RN placeholder, continuity newborn, annulled evening spill, conflicting omission, and excluded v2 parity', () => {
    // R2-P1-1: Only Twin 1 has a timed observation; Twin 2 is on the same day without one -> stays ambiguous.
    const twin1 = reportPatient({
      bedId: 'NEO1',
      clinicalEpisodeId: 'ep-t1',
      patientName: 'RN de María Pérez Soto',
      rut: '',
      neonatalMaternalRut: '11.111.111-1',
      cudyr: undefined,
    });
    const twin2 = reportPatient({
      bedId: 'NEO2',
      clinicalEpisodeId: 'ep-t2',
      patientName: 'RN de María Pérez Soto',
      rut: '',
      neonatalMaternalRut: '11.111.111-1',
      cudyr: undefined,
    });
    const twin1Obs = reportObservation({
      id: 'obs-t1',
      eventKey: 'ev-t1',
      censusDate: '2026-10-02',
      evaluation: {
        ...reportObservation().evaluation,
        clinicalEpisodeId: 'ep-t1',
        sourceEvaluationId: 'ev-t1',
        category: 'C2',
        recordedAt: '2026-10-03T03:00:00-05:00',
      },
      captureContexts: [],
    });
    const timedTwinInput = confirmedReportInput({
      generatedAt: '2026-11-04T20:00:00Z',
      sourcePolicy: 'eloisa_only',
      records: [reportRecord('2026-10-02', { NEO1: twin1, NEO2: twin2 })],
      observations: [twin1Obs],
    });
    const timedTwinExcel = makeSource([
      {
        sourceRow: 10,
        patientName: 'RN DE MARIA PEREZ SOTO',
        document: '11111111-1',
        category: 'C2',
      },
    ]);
    const timedTwinOut = applyCudyrMonthlySources(
      buildCudyrReport(timedTwinInput),
      [timedTwinExcel],
      buildCudyrNeonatalContexts(timedTwinInput)
    );
    expect(
      timedTwinOut.rows.find(r => r.clinicalEpisodeId === 'ep-t1')?.monthlyEvidence
    ).toBeUndefined();
    expect(timedTwinOut.rows.filter(r => r.contextSource === 'eloisa_monthly_report')).toHaveLength(
      1
    );

    // R2-P1-2: Named newborn with BLANK census rut linked to mother's RUN must not route Excel row to mother.
    const motherWithBlankDocBaby = reportPatient({
      bedId: 'H5C1',
      clinicalEpisodeId: 'ep-m-blank',
      patientName: 'Ana Sofía Prueba Ejemplo',
      firstName: 'Ana Sofía',
      lastName: 'Prueba',
      secondLastName: 'Ejemplo',
      rut: '11.111.111-1',
      biologicalSex: 'Femenino',
      cudyr: undefined,
      clinicalCrib: reportPatient({
        bedId: 'H5C1',
        bedMode: 'Cuna',
        clinicalEpisodeId: 'ep-baby-blank',
        patientName: 'Ana Belén Prueba Ejemplo',
        rut: '',
        neonatalMaternalRut: '11.111.111-1',
        cudyr: undefined,
      }),
    });
    const blankBabyInput = confirmedReportInput({
      generatedAt: '2026-11-04T20:00:00Z',
      sourcePolicy: 'eloisa_only',
      records: [reportRecord('2026-10-02', { H5C1: motherWithBlankDocBaby })],
    });
    const blankBabyExcel = makeSource([
      {
        sourceRow: 10,
        patientName: 'Ana Belén Prueba Ejemplo',
        document: '11111111-1',
        category: 'D1',
      },
    ]);
    const blankBabyOut = applyCudyrMonthlySources(
      buildCudyrReport(blankBabyInput),
      [blankBabyExcel],
      buildCudyrNeonatalContexts(blankBabyInput)
    );
    expect(
      blankBabyOut.rows.find(r => r.clinicalEpisodeId === 'ep-m-blank')?.evaluation
    ).toBeNull();

    // R2-P1-3: Two generic "RN" placeholders with empty documents never match.
    const placeholderRn = reportPatient({
      bedId: 'NEO1',
      bedMode: 'Cuna',
      clinicalEpisodeId: 'ep-rn-empty',
      patientName: 'RN',
      rut: '',
      cudyr: undefined,
    });
    const placeholderInput = confirmedReportInput({
      generatedAt: '2026-11-04T20:00:00Z',
      sourcePolicy: 'eloisa_only',
      records: [reportRecord('2026-10-02', { NEO1: placeholderRn })],
    });
    const placeholderExcel = makeSource([
      { sourceRow: 10, patientName: 'RN', document: '', category: 'C2' },
    ]);
    const placeholderOut = applyCudyrMonthlySources(
      buildCudyrReport(placeholderInput),
      [placeholderExcel],
      buildCudyrNeonatalContexts(placeholderInput)
    );
    expect(
      placeholderOut.rows.find(r => r.clinicalEpisodeId === 'ep-rn-empty')?.evaluation
    ).toBeNull();

    // R2-P1-4: Continuity-bridged newborn retains neonatal context and never receives inferred absence.
    const continuityBaby = reportPatient({
      bedId: 'NEO1',
      bedMode: 'Cama',
      clinicalEpisodeId: 'ep-cont-rn',
      patientName: 'Sofía Prueba',
      age: '3d',
      rut: '11.111.111-1',
      admissionDate: '2026-10-01',
      admissionTime: '10:00',
      cudyr: undefined,
    });
    const contInput = confirmedReportInput({
      from: '2026-10-02',
      to: '2026-10-04',
      generatedAt: '2026-11-04T20:00:00Z',
      sourcePolicy: 'eloisa_only',
      coverage: [
        { date: '2026-10-02', state: 'disponible', lastSyncedAt: '', runId: '' },
        { date: '2026-10-03', state: 'sin_censo', lastSyncedAt: '', runId: '' },
        { date: '2026-10-04', state: 'disponible', lastSyncedAt: '', runId: '' },
      ],
      records: [
        reportRecord('2026-10-02', { NEO1: continuityBaby }),
        reportRecord('2026-10-04', { NEO1: continuityBaby }),
      ],
    });
    const withCont = applyCudyrCensusContinuity(buildCudyrReport(contInput));
    const contContexts = extendCudyrNeonatalContextsForContinuity(
      withCont.rows,
      buildCudyrNeonatalContexts(contInput)
    );
    const contRow = withCont.rows.find(r => r.contextSource === 'hhr_census_continuity')!;
    expect(contContexts.get(contRow.key)?.isNewborn).toBe(true);
    const otherExcel = makeSource([
      {
        sourceRow: 10,
        patientName: 'Otra Persona',
        document: '22222222-2',
        category: 'D1',
        sourceDay: 10,
      },
    ]);
    const contAfterAbs = applyCudyrMonthlyAbsenceLinks(withCont, [otherExcel], contContexts);
    expect(contAfterAbs.rows.find(r => r.key === contRow.key)?.monthlyEvidence).toBeUndefined();

    // R2-P1-5: Annulled evening observation on day 3 cannot spill onto day 2; conflicting omitted patient stays por_revisar.
    const adult = reportPatient({ rut: '11.111.111-1', cudyr: undefined });
    const annulledEvening = reportObservation({
      id: 'obs-annulled-ev',
      eventKey: 'ev-annulled',
      censusDate: '2026-10-03',
      evaluation: {
        ...reportObservation().evaluation,
        isDeleted: true,
        recordedAt: '2026-10-03T20:15:00-05:00',
      },
      captureContexts: [],
    });
    const spillBase = buildCudyrReport(
      confirmedReportInput({
        from: '2026-10-02',
        to: '2026-10-03',
        generatedAt: '2026-11-04T20:00:00Z',
        sourcePolicy: 'eloisa_only',
        records: [
          reportRecord('2026-10-02', { R1: adult }),
          reportRecord('2026-10-03', { R1: adult }),
        ],
        observations: [annulledEvening],
      })
    );
    const spillExcel = makeSource([
      {
        sourceRow: 10,
        patientName: adult.patientName,
        document: '11111111-1',
        category: 'C2',
        sourceDay: 3,
      },
    ]);
    const spillOut = applyCudyrMonthlySources(spillBase, [spillExcel]);
    expect(spillOut.rows.find(r => r.date === '2026-10-02')?.evaluation).toBeNull();
    expect(spillOut.rows.find(r => r.date === '2026-10-03')?.cudyrStatus).toBe('por_revisar');

    const conflictBase = buildCudyrReport(
      confirmedReportInput({
        from: '2026-10-02',
        to: '2026-10-02',
        generatedAt: '2026-11-04T20:00:00Z',
        sourcePolicy: 'eloisa_only',
        records: [reportRecord('2026-10-02', { R1: adult })],
        observations: [
          reportObservation({ id: 'c1' }),
          reportObservation({
            id: 'c2',
            evaluation: { ...reportObservation().evaluation, category: 'A1' },
          }),
        ],
      })
    );
    const conflictAfterAbs = applyCudyrMonthlyAbsenceLinks(conflictBase, [otherExcel]);
    expect(conflictAfterAbs.rows[0].cudyrStatus).toBe('por_revisar');
    expect(conflictAfterAbs.rows[0].monthlyEvidence).toBeUndefined();

    // R2-P1-6: Excluded (no_elegible) patient with contingency omitted from Excel keeps monthlyEvidence undefined (v2 parity).
    const excludedContingency = reportPatient({
      bedId: 'CMA1',
      location: 'CMA Hospitalizados',
      rut: '11.111.111-1',
      cudyr: undefined,
      evaluationScores: {
        cudyr: {
          category: 'B2',
          source: 'HHR · ajuste administrativo',
          recordedDate: '2026-10-02',
          adjustmentReason: 'Caída Eloísa',
          adjustmentEvidence: 'ticket/outage',
        },
      },
    });
    const exclBase = buildCudyrReport(
      confirmedReportInput({
        from: '2026-10-02',
        to: '2026-10-02',
        generatedAt: '2026-11-04T20:00:00Z',
        sourcePolicy: 'eloisa_only',
        records: [reportRecord('2026-10-02', { CMA1: excludedContingency })],
      })
    );
    const exclAfterAbs = applyCudyrMonthlyAbsenceLinks(exclBase, [otherExcel]);
    expect(exclAfterAbs.rows[0].eligibility).toBe('no_elegible');
    expect(exclAfterAbs.rows[0].monthlyEvidence).toBeUndefined();

    // R3 variants:
    // 1) Legacy twin without clinicalEpisodeId still blocks assigning to timed twin.
    const legacyTwinInput = confirmedReportInput({
      generatedAt: '2026-11-04T20:00:00Z',
      sourcePolicy: 'eloisa_only',
      records: [
        reportRecord('2026-10-02', {
          NEO1: twin1,
          NEO2: { ...twin2, clinicalEpisodeId: undefined },
        }),
      ],
      observations: [twin1Obs],
    });
    const legacyTwinOut = applyCudyrMonthlySources(
      buildCudyrReport(legacyTwinInput),
      [timedTwinExcel],
      buildCudyrNeonatalContexts(legacyTwinInput)
    );
    expect(
      legacyTwinOut.rows.find(r => r.clinicalEpisodeId === 'ep-t1')?.monthlyEvidence
    ).toBeUndefined();

    // 2) Punctuation-only "-" document never bypasses placeholder guards (projection OR V2 verification).
    const dashExcel = makeSource(
      [{ sourceRow: 10, patientName: 'RN', document: '-', category: 'C2' }],
      'archive-dash',
      '2026-11-03T17:00:00Z',
      '2026-11-03T18:00:00Z'
    );
    const dashOut = applyCudyrMonthlySources(
      buildCudyrReport(placeholderInput),
      [dashExcel],
      buildCudyrNeonatalContexts(placeholderInput)
    );
    expect(dashOut.rows.find(r => r.clinicalEpisodeId === 'ep-rn-empty')?.evaluation).toBeNull();
    const rnWithMaternal = reportPatient({
      bedId: 'NEO1',
      bedMode: 'Cuna',
      clinicalEpisodeId: 'ep-rn-maternal',
      patientName: 'RN',
      rut: '',
      neonatalMaternalRut: '11.111.111-1',
      cudyr: undefined,
    });
    const rnMatInput = confirmedReportInput({
      generatedAt: '2026-11-04T20:00:00Z',
      sourcePolicy: 'eloisa_only',
      records: [reportRecord('2026-10-02', { NEO1: rnWithMaternal })],
    });
    const rnMatV1 = makeSource([
      { sourceRow: 10, patientName: 'RN', document: '11111111-1', category: 'C2' },
    ]);
    const rnMatProjected = applyCudyrMonthlySources(
      buildCudyrReport(rnMatInput),
      [rnMatV1],
      buildCudyrNeonatalContexts(rnMatInput)
    );
    expect(verifyCudyrMonthlySources(rnMatProjected, [dashExcel]).unresolved).toBeGreaterThan(0);

    // 3) Annulled evening obs on day 3 cannot spill onto day 2 when query ends on day 2.
    const truncatedSpillBase = buildCudyrReport(
      confirmedReportInput({
        from: '2026-10-02',
        to: '2026-10-02',
        generatedAt: '2026-11-04T20:00:00Z',
        sourcePolicy: 'eloisa_only',
        records: [reportRecord('2026-10-02', { R1: adult })],
        observations: [annulledEvening],
      })
    );
    const truncatedSpillOut = applyCudyrMonthlySources(truncatedSpillBase, [spillExcel]);
    expect(truncatedSpillOut.rows[0].evaluation).toBeNull();

    // 4) Conflicting observation with a capture receipt stays pending in archive coverage.
    const conflictWithReceipt = buildCudyrReport(
      confirmedReportInput({
        from: '2026-10-02',
        to: '2026-10-02',
        generatedAt: '2026-11-04T20:00:00Z',
        sourcePolicy: 'eloisa_only',
        records: [reportRecord('2026-10-02', { R1: adult })],
        observations: [
          reportObservation({ id: 'c1' }),
          reportObservation({
            id: 'c2',
            evaluation: { ...reportObservation().evaluation, category: 'A1' },
          }),
        ],
        captures: [
          reportCapture({
            observationIds: [],
            capture: { ...reportCapture().capture, totalEvaluations: 0 },
          }),
        ],
      })
    );
    expect(
      cudyrArchiveCoverage(conflictWithReceipt, new Date(conflictWithReceipt.generatedAt)).find(
        d => d.date === '2026-10-02'
      )?.state
    ).toBe('pending');

    // 5) Combined mother readmission + newborn sharing RUN counts 2 patients (not 3).
    const combinedExcl = buildCudyrReport(
      confirmedReportInput({
        from: '2026-10-02',
        to: '2026-10-03',
        records: [
          reportRecord('2026-10-02', {
            CMA1: reportPatient({
              clinicalEpisodeId: 'ep-m-1',
              patientName: 'Ana Sofía Prueba',
              rut: '11.111.111-1',
              location: 'CMA Hospitalizados',
              clinicalCrib: reportPatient({
                bedId: 'CMA1',
                bedMode: 'Cuna',
                clinicalEpisodeId: 'ep-b-1',
                patientName: 'Sofía Prueba',
                rut: '11.111.111-1',
              }),
            }),
          }),
          reportRecord('2026-10-03', {
            CMA1: reportPatient({
              clinicalEpisodeId: 'ep-m-2',
              patientName: 'Ana Sofía Prueba',
              rut: '11.111.111-1',
              location: 'CMA Hospitalizados',
            }),
          }),
        ],
      })
    );
    const combinedSummary = cudyrExclusionSummary(combinedExcl.rows);
    expect(combinedSummary.patientDays).toBe(3);
    expect(combinedSummary.patients).toBe(2);
  });

  it('lets live Eloísa observations prevail over admin contingencies under eloisa_only without resurrecting deleted observations', () => {
    const contingency = {
      category: 'A1',
      source: 'HHR · ajuste administrativo',
      recordedDate: '2026-10-02',
      adjustmentReason: 'Caída temporal Eloísa',
      adjustmentEvidence: 'ticket/outage',
    };
    const patient = reportPatient({ evaluationScores: { cudyr: contingency } });

    const withLiveEloisa = buildCudyrReport(
      reportInput({
        sourcePolicy: 'eloisa_only',
        records: [reportRecord('2026-10-02', { R1: patient })],
        observations: [reportObservation()],
        captures: [reportCapture()],
      })
    );
    expect(withLiveEloisa.rows[0].evaluation).toMatchObject({
      category: 'C2',
      source: 'Eloísa · Gestión de Camas',
    });

    const deletedObs = reportObservation({
      evaluation: { ...reportObservation().evaluation, isDeleted: true },
    });
    const withAnnulled = buildCudyrReport(
      reportInput({
        sourcePolicy: 'eloisa_only',
        records: [reportRecord('2026-10-02', { R1: patient })],
        observations: [deletedObs],
      })
    );
    expect(withAnnulled.rows[0].evaluation).toBeNull();

    const duringOutage = buildCudyrReport(
      reportInput({
        sourcePolicy: 'eloisa_only',
        records: [reportRecord('2026-10-02', { R1: patient })],
        observations: [],
      })
    );
    expect(duringOutage.rows[0].evaluation).toMatchObject({
      category: 'A1',
      source: 'HHR · ajuste administrativo',
      adjustmentReason: 'Caída temporal Eloísa',
    });
    // Preserves PR 1 exact warning text for historical v2 fingerprint compatibility (P1-10).
    expect(duringOutage.rows[0].warnings).toContain('Ajuste administrativo HHR aplicado.');
  });

  it('omits dangling separator on optional-note exclusions and writes "al menos 8 horas" in essential workbook', async () => {
    const data = buildCudyrReport(
      confirmedReportInput({
        exclusions: [
          {
            id: 'a'.repeat(64),
            date: '2026-10-02',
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
    expect(data.rows[0].eligibility).toBe('no_elegible');
    expect(data.rows[0].eligibilityReason).toBe('Alta médica antes del corte (01:00)');
    expect(data.rows[0].eligibilityReason.endsWith(': ')).toBe(false);

    const { workbook } = await buildCudyrEssentialWorkbook(data);
    const summary = workbook.getWorksheet('Resumen CUDYR Mensual')!;
    expect(String(summary.getCell('A25').value)).toContain('al menos 8 horas');
    expect(String(summary.getCell('A25').value)).not.toContain('más de 8 horas');
  });

  it('freezes synthetic adult and neonatal v2 day fingerprints without leaking transient context', async () => {
    const adultInput = confirmedReportInput({
      from: '2026-10-02',
      to: '2026-10-02',
      generatedAt: '2026-10-05T15:00:00Z',
      coverage: [{ date: '2026-10-02', state: 'disponible', lastSyncedAt: '', runId: '' }],
      records: [
        reportRecord('2026-10-02', {
          R1: reportPatient({
            rut: '11.111.111-1',
            clinicalCrib: reportPatient({
              bedId: 'R1',
              bedMode: 'Cuna',
              clinicalEpisodeId: 'ep-crib-frozen',
              patientName: 'Rn De Paciente Sintético',
              rut: '',
            }),
          }),
        }),
      ],
    });
    const dataset = buildCudyrReport(adultInput);
    const hashBeforeContexts = await cudyrDayFingerprint(dataset, '2026-10-02');
    const contexts = buildCudyrNeonatalContexts(adultInput);
    expect(contexts.size).toBe(1);
    const hashAfterContexts = await cudyrDayFingerprint(dataset, '2026-10-02');
    expect(hashAfterContexts).toBe(hashBeforeContexts);
    expect(hashBeforeContexts).toMatch(/^[a-f0-9]{64}$/);
  });

  it('rejects later archive provisional confirmation when documents conflict and avoids double-counting adult name corrections in exclusion summary', () => {
    // Greptile P2 #2: A later archive with "RN" and a different non-empty RUN must NOT confirm by name.
    const provisionalRn = reportPatient({
      bedId: 'NEO1',
      bedMode: 'Cuna',
      clinicalEpisodeId: 'ep-rn-prov',
      patientName: 'RN',
      rut: '25.111.222-3',
      cudyr: undefined,
    });
    const baseInput = confirmedReportInput({
      generatedAt: '2026-11-04T20:00:00Z',
      sourcePolicy: 'eloisa_only',
      records: [reportRecord('2026-10-02', { NEO1: provisionalRn })],
    });
    const firstArchive = makeSource(
      [{ sourceRow: 10, patientName: 'RN', document: '25.111.222-3', category: 'D1' }],
      'archive-first'
    );
    const projected = applyCudyrMonthlySources(
      buildCudyrReport(baseInput),
      [firstArchive],
      buildCudyrNeonatalContexts(baseInput)
    );
    const rnRow = projected.rows.find(r => r.clinicalEpisodeId === 'ep-rn-prov')!;
    // Simulate a prior provisional match recorded on the row.
    rnRow.monthlyEvidence = {
      ...rnRow.monthlyEvidence!,
      identityMatch: 'neonatal_provisional_match',
      sourcePatientName: 'RN',
    };
    const conflictingLaterArchive = makeSource(
      [{ sourceRow: 12, patientName: 'RN', document: '99.999.999-9', category: 'D1' }],
      'archive-conflict'
    );
    const verification = verifyCudyrMonthlySources(projected, [conflictingLaterArchive]);
    const check = verification.checks.find(c => c.key === 'archive-conflict:12:3');
    expect(check?.needsReview).toBe(true);

    // Greptile P2 #3: Adult name correction across excluded days (same episode or readmission) stays 1 patient.
    const renamedAdult = buildCudyrReport(
      confirmedReportInput({
        from: '2026-10-02',
        to: '2026-10-04',
        records: [
          reportRecord('2026-10-02', {
            CMA1: reportPatient({
              clinicalEpisodeId: 'ep-adult-1',
              patientName: 'Ana Prueba',
              rut: '11.111.111-1',
              location: 'CMA Hospitalizados',
            }),
          }),
          reportRecord('2026-10-03', {
            CMA1: reportPatient({
              clinicalEpisodeId: 'ep-adult-1',
              patientName: 'Ana Sofía Prueba',
              rut: '11.111.111-1',
              location: 'CMA Hospitalizados',
            }),
          }),
          reportRecord('2026-10-04', {
            CMA1: reportPatient({
              clinicalEpisodeId: 'ep-adult-2',
              patientName: 'Ana Sofía Prueba',
              rut: '11.111.111-1',
              location: 'CMA Hospitalizados',
            }),
          }),
        ],
      })
    );
    const renamedSummary = cudyrExclusionSummary(renamedAdult.rows);
    expect(renamedSummary.patientDays).toBe(3);
    expect(renamedSummary.patients).toBe(1);
  });
});
