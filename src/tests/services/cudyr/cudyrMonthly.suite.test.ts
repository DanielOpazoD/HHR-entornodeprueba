import { confirmedReportInput, reportInput, reportPatient, reportRecord } from './reportFixtures';
import { CUDYR_ADMIN_ADJUSTMENT_SOURCE } from '@/domain/evaluationScales/importedCudyr';
import {
  compareCudyrMonth,
  cudyrMonthlyInventory,
} from '@/features/cudyr/reconciliation/cudyrMonthlyComparison';
import { verifyCudyrMonthlySources } from '@/features/cudyr/recovery/cudyrMonthlyVerification';
import { cudyrArchiveCoverage } from '@/services/cudyr/cudyrArchiveCoverage';
import { applyCudyrMonthlyAbsenceLinks } from '@/services/cudyr/cudyrMonthlyAbsenceLinks';
import { resolveRepeatedMonthlyEpisodes } from '@/services/cudyr/cudyrMonthlyEpisodeLink';
import { applyCudyrMonthlySources } from '@/services/cudyr/cudyrMonthlyProjection';
import { buildCudyrReport } from '@/services/cudyr/cudyrReportModel';
import type { ArchivedCudyrSupplement } from '@/services/cudyr/cudyrSupplementService';
import { supplementRequest } from '@/tests/fixtures/cudyrSupplementFixture';
import type { CudyrReportEvaluation } from '@/types/domain/cudyrReport';
import type { CudyrSupplementReport } from '@/types/domain/cudyrSupplement';
import { describe, expect, it } from 'vitest';

describe('cudyrMonthlyAbsenceLinks', () => {
  const make = () => {
    const data = buildCudyrReport(
      confirmedReportInput({ records: [reportRecord('2026-10-02', { R1: reportPatient() })] })
    );
    data.from = '2026-10-01';
    data.to = '2026-10-05';
    data.generatedAt = '2026-11-02T20:00:00Z';
    const row = data.rows[0];
    row.evaluation = null;
    row.cudyrStatus = 'sin_captura';
    row.applicationPending = false;
    const report = supplementRequest().report;
    report.patients = [report.patients[0]];
    const patient = report.patients[0];
    patient.patientName = row.patientName;
    patient.document = row.rut;
    patient.days = patient.days.map(d => ({
      ...d,
      category: d.sourceDay === 3 ? 'C2' : null,
      originalValue: d.sourceDay === 3 ? 'C2' : '',
      state: d.sourceDay === 3 ? 'category' : 'blank',
    }));
    const source = {
      id: 'archive',
      bytesVerified: true,
      month: '2026-10',
      report,
      importedAt: '2026-11-02T18:00:00Z',
      capture: { source: 'extension_monthly_report', observedAt: '2026-11-02T17:00:00Z' },
    } as ArchivedCudyrSupplement;
    const projected = applyCudyrMonthlySources(data, [source]);
    projected.rows.push({
      ...row,
      key: 'blank',
      date: '2026-10-03',
      warnings: ['Informe mensual: identidad o turno ambiguo; requiere cotejo.'],
    });
    return { data: projected, source };
  };

  describe('empty monthly cells after an established episode association', () => {
    it('confirms absence for the same episode without changing eligibility, census or scores', () => {
      const { data, source } = make();
      const before = structuredClone(data);
      const result = applyCudyrMonthlyAbsenceLinks(data, [source]);
      const row = result.rows.find(r => r.key === 'blank')!;
      expect(row.monthlyEvidence).toMatchObject({
        state: 'absent',
        sourceRow: source.report.patients[0].sourceRow,
        sourceDate: '2026-10-04',
        linkMethod: 'episode_timeline',
      });
      expect(row.cudyrStatus).toBe('sin_registro_observado');
      expect(row.evaluation).toBeNull();
      expect(row.eligibility).toBe(data.rows[1].eligibility);
      expect(row.warnings).toEqual([]);
      expect(data).toEqual(before);
      const check = verifyCudyrMonthlySources(result, [source]).checks.find(
        c => c.date === '2026-10-04'
      );
      expect(check).toMatchObject({ state: 'empty', needsReview: false });
    });
    it('does not conflate an RN sharing the document with the proven adult episode', () => {
      const { data, source } = make();
      data.rows.push({
        ...data.rows[1],
        key: 'rn',
        patientName: 'RN DE ' + data.rows[1].patientName,
        clinicalEpisodeId: 'rn',
      });
      const rows = applyCudyrMonthlyAbsenceLinks(data, [source]).rows;
      expect(rows.find(r => r.key === 'blank')?.monthlyEvidence?.state).toBe('absent');
      expect(rows.find(r => r.key === 'rn')?.monthlyEvidence).toBeUndefined();
    });
    it.each([
      'no anchor',
      'conflicting anchor',
      'unlinked positive',
      'two episodes',
      'shared episode identity',
      'two source rows',
      'concurrent candidate',
      'existing result',
      'unfinished source',
      'unparsed value',
      'nonempty value',
    ])('keeps verification pending for %s', kind => {
      const { data, source } = make();
      const anchor = data.rows[0],
        target = data.rows[1],
        patient = source.report.patients[0];
      if (kind === 'unparsed value') patient.days[3].state = 'uncategorized';
      if (kind === 'nonempty value') patient.days[3].originalValue = 'UNKNOWN';
      if (kind === 'no anchor') data.rows.shift();
      if (kind === 'conflicting anchor') anchor.monthlyEvidence!.state = 'conflict';
      if (kind === 'unlinked positive') patient.days[4].category = 'D2';
      if (kind === 'two episodes') target.clinicalEpisodeId = 'another';
      if (kind === 'shared episode identity') target.patientName = 'Another person';
      if (kind === 'two source rows') {
        source.report.patients.push({ ...patient, sourceRow: 99 });
        data.rows.push({
          ...anchor,
          key: 'anchor2',
          monthlyEvidence: { ...anchor.monthlyEvidence!, sourceRow: 99 },
        });
      }
      if (kind === 'concurrent candidate')
        data.rows.push({ ...target, key: 'duplicate', clinicalEpisodeId: 'other' });
      if (kind === 'existing result') target.evaluation = { ...anchor.evaluation! };
      if (kind === 'unfinished source') source.capture!.observedAt = '2026-10-02T10:00:00Z';
      expect(
        applyCudyrMonthlyAbsenceLinks(data, [source]).rows.find(r => r.key === 'blank')
          ?.monthlyEvidence
      ).toBeUndefined();
    });
    it('does not fill a blank from an older source after a newer report loses the proven association', () => {
      const { data, source } = make();
      const newer = structuredClone(source);
      newer.id = 'new';
      newer.capture!.observedAt = '2026-11-02T19:00:00Z';
      expect(
        applyCudyrMonthlyAbsenceLinks(data, [source, newer]).rows[1].monthlyEvidence
      ).toBeUndefined();
    });
    it('marks a validated census RUN absent from a complete final monthly report as no record', () => {
      const { data, source } = make();
      data.rows = data.rows.slice(1);
      data.rows[0].rut = '11.111.111-1';
      source.report.patients[0].document = '22.222.222-2';
      source.report.patients[0].patientName = 'Otra persona';
      const result = applyCudyrMonthlyAbsenceLinks(data, [source]);
      expect(result.rows[0].monthlyEvidence?.state).toBe('absent');
      expect(result.rows[0].cudyrStatus).toBe('sin_registro_observado');
      const incomplete = structuredClone(source);
      incomplete.bytesVerified = false;
      expect(
        applyCudyrMonthlyAbsenceLinks(data, [incomplete]).rows[0].monthlyEvidence
      ).toBeUndefined();
      const shared = structuredClone(source);
      shared.report.patients[0].document = '11111111-1';
      expect(applyCudyrMonthlyAbsenceLinks(data, [shared]).rows[0].monthlyEvidence).toBeUndefined();
    });
  });

  it('does not infer absence when a document-less positive has a compatible normalized name', () => {
    const { data, source } = make();
    const row = data.rows.find(r => r.key === 'blank')!;
    row.rut = '11.111.111-1';
    row.patientName = 'Ana Pérez';
    row.firstName = 'Ana';
    row.lastName = 'Pérez';
    source.report.patients[0].document = '';
    source.report.patients[0].patientName = 'Ana Urgencias Pérez';
    const result = applyCudyrMonthlyAbsenceLinks(data, [source]);
    expect(result.rows.find(r => r.key === 'blank')!.monthlyEvidence).toBeUndefined();
  });

  describe('an authorized administrative contingency on an empty monthly cell', () => {
    const contingency = (patch: Partial<CudyrReportEvaluation> = {}): CudyrReportEvaluation => ({
      category: 'C2',
      source: CUDYR_ADMIN_ADJUSTMENT_SOURCE,
      recordedAt: '2026-10-04T08:00:00Z',
      sourceEvaluationId: 'contingency',
      author: 'Administración sintética',
      authorId: 'admin-1',
      authorRole: 'admin',
      adjustmentReason: 'Noche sin internet documentada',
      adjustmentEvidence: 'Planilla en papel sintética',
      ...patch,
    });
    // The person returns later in the month, so the direct projection cannot own the blank cell.
    const withContingency = (patch: Partial<CudyrReportEvaluation> = {}) => {
      const { data, source } = make();
      const target = data.rows.find(r => r.key === 'blank')!;
      target.evaluation = contingency(patch);
      target.evaluationCount = 1;
      target.cudyrStatus = 'registrado';
      data.rows.push({
        ...target,
        key: 'readmission',
        date: '2026-10-05',
        clinicalEpisodeId: 'readmission-episode',
        evaluation: null,
        cudyrStatus: 'sin_captura',
        warnings: [],
      });
      return { data, source };
    };

    it('receives the episode absence and keeps its category, so the night is verified', () => {
      const { data, source } = withContingency();
      data.coverage.push({
        ...data.coverage.find(d => d.date === '2026-10-02')!,
        date: '2026-10-03',
      });
      const night = (d: typeof data) =>
        cudyrArchiveCoverage(d, new Date(d.generatedAt)).find(day => day.date === '2026-10-03');
      expect(night(data)?.state).toBe('pending');
      const result = applyCudyrMonthlyAbsenceLinks(data, [source]);
      const row = result.rows.find(r => r.key === 'blank')!;
      expect(row.monthlyEvidence).toMatchObject({
        state: 'absent',
        sourceDate: '2026-10-04',
        linkMethod: 'episode_timeline',
      });
      expect(row.evaluation).toEqual(contingency());
      expect(row.cudyrStatus).toBe('registrado');
      expect(row.warnings).toEqual([]);
      expect(result.rows.find(r => r.key === 'readmission')?.monthlyEvidence).toBeUndefined();
      expect(night(result)?.state).toBe('complete');
      expect(
        verifyCudyrMonthlySources(result, [source]).checks.find(c => c.date === '2026-10-04')
      ).toMatchObject({ state: 'empty', needsReview: false });
    });
    it.each([
      ['without a reason', { adjustmentReason: ' ' }],
      ['without evidence', { adjustmentEvidence: '' }],
      ['from another source', { source: 'HHR · manual' }],
    ])('leaves an evaluated row %s untouched', (_, patch) => {
      const { data, source } = withContingency(patch);
      const row = applyCudyrMonthlyAbsenceLinks(data, [source]).rows.find(r => r.key === 'blank')!;
      expect(row.monthlyEvidence).toBeUndefined();
      expect(row.cudyrStatus).toBe('registrado');
    });
  });
});

describe('cudyrMonthlyComparison', () => {
  const dataset = () => {
    const d = buildCudyrReport(reportInput());
    d.from = '2026-07-01';
    d.to = '2026-07-31';
    const r = d.rows[0];
    r.date = '2026-07-19';
    r.patientName = 'Paciente Sintético';
    r.rut = 'ID-TEST';
    r.evaluation = {
      category: 'C2',
      source: 'Eloísa · Gestión de Camas',
      recordedAt: '2026-07-20T03:00:00-06:00',
      sourceEvaluationId: '',
      author: 'Autora Sintética',
      authorId: '',
      authorRole: '',
    };
    return d;
  };
  const report = (category = 'C2', date = '2026-07-20'): CudyrSupplementReport => ({
    schemaVersion: 1,
    source: 'eloisa_monthly_report',
    month: '2026-07',
    establishment: 'Hospital Hanga Roa',
    generatedLabel: '',
    sheet: 'Synthetic',
    patients: [
      {
        sourceRow: 5,
        ordinal: 1,
        patientName: 'Paciente Sintético',
        document: 'ID-TEST',
        clinicalRecord: '',
        diagnosis: '',
        hospitalDays: '',
        service: '',
        dischargeCondition: '',
        days: [
          {
            sourceDay: Number(date.slice(-2)),
            sourceColumn: 12,
            sourceDate: date,
            originalValue: category,
            category: category === 'S/C' ? null : category,
            state: category === 'S/C' ? 'uncategorized' : 'category',
          },
        ],
      },
    ],
  });
  describe('read-only monthly reconciliation', () => {
    it('matches an instant after UTC midnight to its hospital calendar day without mutating data', () => {
      const d = dataset();
      const evaluation = d.rows[0].evaluation;
      if (!evaluation) throw new Error('Synthetic evaluation required');
      evaluation.recordedAt = '2026-07-21T05:30:00.000Z';
      const before = JSON.stringify(d);
      expect(compareCudyrMonth(d, report())[0]).toMatchObject({
        status: 'compatible',
        sourceDate: '2026-07-20',
        candidateKeys: [d.rows[0].key],
      });
      expect(JSON.stringify(d)).toBe(before);
    });

    it('compares source calendar dates without overwriting census date, exclusions or totals', () => {
      const d = dataset();
      d.rows[0].eligibility = 'no_elegible';
      d.rows[0].modality = 'cma';
      const before = JSON.stringify(d);
      expect(compareCudyrMonth(d, report())[0]).toMatchObject({
        status: 'compatible',
        sourceDate: '2026-07-20',
        candidateKeys: [d.rows[0].key],
      });
      expect(JSON.stringify(d)).toBe(before);
    });
    it('retains a genuine category difference and explicit S/C as documentary disagreement', () => {
      for (const category of ['C1', 'S/C'])
        expect(compareCudyrMonth(dataset(), report(category))[0].status).toBe(
          'category_difference'
        );
    });
    it('does not match an unrelated application simply because its census date equals the source day', () => {
      expect(compareCudyrMonth(dataset(), report('C2', '2026-07-19'))[0].status).toBe(
        'date_review'
      );
    });
    it('keeps manual results and missing dates separate from source applications', () => {
      const d = dataset();
      d.rows[0].evaluation!.recordedAt = '';
      d.rows[0].evaluation!.source = 'HHR · puntuación manual';
      const result = compareCudyrMonth(d, report('C2', '2026-07-19'));
      expect(result.map(r => r.status)).toEqual(['date_review', 'hhr_only']);
      expect(cudyrMonthlyInventory(d).manual).toBe(1);
    });
    it('does not fuse a newborn and another identity sharing a document', () => {
      const d = dataset();
      d.rows.push({
        ...d.rows[0],
        key: 'newborn',
        clinicalEpisodeId: 'rn',
        patientName: 'RN Sintético',
        modality: 'cuna',
        eligibility: 'no_elegible',
      });
      expect(compareCudyrMonth(d, report())[0].status).toBe('identity_review');
    });
    it('recognizes shared identities in the source even if only one is present in HHR', () => {
      const r = report();
      r.patients.push({ ...r.patients[0], sourceRow: 6, patientName: 'RN Sintético' });
      expect(
        compareCudyrMonth(dataset(), r)
          .filter(x => x.source === 'Categorización Eloísa')
          .every(x => x.status === 'identity_review')
      ).toBe(true);
    });
    it('never reuses one HHR result to reconcile duplicate documentary identities', () => {
      for (const category of ['C2', 'C1']) {
        const r = report();
        r.patients.push({
          ...report(category).patients[0],
          sourceRow: 6,
          clinicalRecord: 'ANOTHER-FICHA',
        });
        const compared = compareCudyrMonth(dataset(), r);
        expect(compared.slice(0, 2).map(x => x.status)).toEqual([
          'identity_review',
          'identity_review',
        ]);
        expect(compared[2].status).toBe('hhr_only');
      }
    });
    it('does not choose an episode from two same-name re-admission candidates by category', () => {
      const d = dataset();
      d.rows.push({
        ...d.rows[0],
        key: 'readmission',
        clinicalEpisodeId: 'other',
        evaluation: { ...d.rows[0].evaluation!, category: 'D3' },
      });
      expect(compareCudyrMonth(d, report())[0].status).toBe('identity_review');
    });
    it('keeps missing episode, missing document and mismatched name pending', () => {
      for (const patch of [{ clinicalEpisodeId: '' }, { patientName: 'Otra Persona' }]) {
        const d = dataset();
        Object.assign(d.rows[0], patch);
        expect(compareCudyrMonth(d, report())[0].status).toBe('identity_review');
      }
      const r = report();
      r.patients[0].document = '';
      expect(compareCudyrMonth(dataset(), r)[0].status).toBe('identity_review');
    });
    it('flags next-month evidence rather than losing the final night shift', () => {
      const d = dataset();
      d.rows[0].date = '2026-07-31';
      d.rows[0].evaluation!.recordedAt = '2026-08-01T03:00:00-06:00';
      expect(compareCudyrMonth(d, { ...report(), patients: [] })[0]).toMatchObject({
        status: 'hhr_only',
        sourceDate: '2026-08-01',
      });
      expect(compareCudyrMonth(d, { ...report(), patients: [] })[0].reason).toContain('otro mes');
    });
    it('does not convert a blank cell or an absent HHR result into noncompliance', () => {
      const r = report();
      r.patients[0].days[0].state = 'blank';
      r.patients[0].days[0].category = null;
      expect(compareCudyrMonth(dataset(), r).every(x => x.status === 'hhr_only')).toBe(true);
      const d = dataset();
      d.rows[0].evaluation = null;
      expect(compareCudyrMonth(d, report('C2', '2026-07-19'))[0].status).toBe('no_hhr_result');
    });
    it('leaves discharge context provisional and preserves each original discharge row', () => {
      const d = dataset();
      const before = JSON.stringify(d);
      const row = {
        sourceRow: 5,
        patientName: 'Paciente Sintético',
        document: 'ID-TEST',
        date: '2026-07-21',
        time: '12:00',
        bed: 'Cuna H1C1',
        service: 'MQ',
        diagnosis: 'Sintético',
      };
      const result = compareCudyrMonth(d, undefined, {
        from: d.from,
        to: d.to,
        generatedLabel: '',
        rows: [row, { ...row, sourceRow: 6 }],
      });
      expect(result).toHaveLength(2);
      expect(result.every(r => r.status === 'discharge_review')).toBe(true);
      expect(JSON.stringify(d)).toBe(before);
    });
  });
});

describe('cudyrMonthlyEpisodeLink', () => {
  const fixture = () => {
    const data = buildCudyrReport(
      confirmedReportInput({ records: [reportRecord('2026-10-02', { R1: reportPatient() })] })
    );
    const base = data.rows[0];
    data.from = '2026-10-01';
    data.to = '2026-10-31';
    data.generatedAt = '2026-11-02T20:00:00Z';
    data.rows = [1, 2, 3, 4, 12, 13, 14, 15].map(day => ({
      ...base,
      key: `day-${day}`,
      date: `2026-10-${String(day).padStart(2, '0')}`,
      clinicalEpisodeId: day < 10 ? 'episode-a' : 'episode-b',
      admissionDate: day < 10 ? '2026-10-01' : '2026-10-12',
      admissionTime: '12:00',
      admissionEvidenceConflict: false,
      resolvedSystemDeparture: [4, 15].includes(day),
      evaluation: null,
      cudyrStatus: 'sin_captura',
      contextSource: 'hhr_daily',
      warnings: [],
      applicationPending: false,
      eligibility: day === 1 ? 'no_elegible' : 'elegible',
    }));
    const report = supplementRequest().report;
    const p = report.patients[0];
    report.patients = [
      [2, 3],
      [13, 14],
    ].map((positive, index) => ({
      ...p,
      patientName: base.patientName,
      document: base.rut,
      sourceRow: 10 + index,
      days: p.days.map(d => ({
        ...d,
        category: positive.includes(d.sourceDay) ? 'C2' : null,
        originalValue: positive.includes(d.sourceDay) ? 'C2' : '',
        state: positive.includes(d.sourceDay) ? 'category' : 'blank',
      })),
    }));
    const source = {
      id: 'source',
      month: '2026-10',
      report,
      bytesVerified: true,
      importedAt: '2026-11-02T19:00:00Z',
      capture: { source: 'extension_monthly_report', observedAt: '2026-11-02T18:00:00Z' },
    } as ArchivedCudyrSupplement;
    return { data, report, source };
  };

  describe('repeated monthly identities resolved by episode timeline', () => {
    it('links separate stays without duplicating patient-days or changing eligibility', () => {
      const { data, report, source } = fixture();
      const before = JSON.stringify(data);
      expect([...resolveRepeatedMonthlyEpisodes(data, report).links]).toEqual([
        [10, 'episode-a'],
        [11, 'episode-b'],
      ]);
      const output = applyCudyrMonthlySources(data, [source]);
      expect(output.rows).toHaveLength(data.rows.length);
      const found = output.rows.filter(r => r.evaluation);
      expect(found).toHaveLength(4);
      expect(found.every(r => r.monthlyEvidence?.linkMethod === 'episode_timeline')).toBe(true);
      expect(found.every(r => !r.warnings.some(w => w.includes('identidad o turno ambiguo')))).toBe(
        true
      );
      expect(found.find(r => r.date === '2026-10-01')?.eligibility).toBe('no_elegible');
      expect(
        verifyCudyrMonthlySources(output, [source])
          .checks.filter(c => c.state === 'found')
          .every(c => !c.needsReview)
      ).toBe(true);
      expect(JSON.stringify(data)).toBe(before);
    });
    it('does not manufacture a census row on a missing day within a known stay', () => {
      const { data, source } = fixture();
      data.rows = data.rows.filter(r => r.date !== '2026-10-01');
      const output = applyCudyrMonthlySources(data, [source]);
      expect(output.rows.find(r => r.date === '2026-10-02')?.monthlyEvidence?.linkMethod).toBe(
        'episode_timeline'
      );
      const missing = output.rows.find(r => r.date === '2026-10-01')!;
      expect(missing.clinicalEpisodeId).toBe('');
      expect(missing.eligibility).toBe('por_revisar');
      expect(missing.bedId).toBe('');
    });
    it.each(['overlap', 'shared RUT', 'conflicting admission', 'missing episode', 'same episode'])(
      'refuses unsafe linkage: %s',
      kind => {
        const { data, report } = fixture();
        if (kind === 'overlap') report.patients[1].days[1].category = 'C2';
        if (kind === 'shared RUT')
          data.rows.push({
            ...data.rows[0],
            key: 'rn',
            patientName: 'RN DE ' + data.rows[0].patientName,
            clinicalEpisodeId: 'rn',
          });
        if (kind === 'conflicting admission') data.rows[0].admissionEvidenceConflict = true;
        if (kind === 'missing episode') data.rows[0].clinicalEpisodeId = '';
        if (kind === 'same episode')
          data.rows.forEach(r => {
            r.clinicalEpisodeId = 'one';
            r.admissionDate = '2026-10-01';
            r.resolvedSystemDeparture = false;
          });
        expect(resolveRepeatedMonthlyEpisodes(data, report).links.size).toBe(0);
      }
    );
    it('does not link a source row whose positive dates cross two episodes', () => {
      const { data, report } = fixture();
      report.patients[0].days[12].category = 'C2';
      report.patients[1].days[12].category = null;
      expect(resolveRepeatedMonthlyEpisodes(data, report).links.has(10)).toBe(false);
    });
    it('does not use category agreement as episode evidence', () => {
      const { data, report } = fixture();
      data.rows.push({ ...data.rows[0], key: 'competing', clinicalEpisodeId: 'competing' });
      expect(resolveRepeatedMonthlyEpisodes(data, report).links.has(10)).toBe(false);
    });
    it('does not assert absent cells for repeated stays after resolving their positives', () => {
      const { data, source } = fixture();
      const row = applyCudyrMonthlySources(data, [source]).rows.find(r => r.date === '2026-10-03')!;
      expect(row.cudyrStatus).toBe('sin_captura');
      expect(row.monthlyEvidence).toBeUndefined();
    });
  });
});
