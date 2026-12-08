import {
  confirmedReportInput,
  reportInput,
  reportObservation,
  reportPatient,
  reportRecord,
} from './reportFixtures';
import {
  buildCudyrMonthlyIndicator,
  cudyrMonthlyIndicatorRange,
} from '@/features/cudyr/indicator/cudyrMonthlyIndicator';
import { verifyCudyrMonthlySources } from '@/features/cudyr/recovery/cudyrMonthlyVerification';
import {
  buildCudyrRecoveryPlan,
  cudyrRecoveryGuidance,
} from '@/features/cudyr/recovery/cudyrRecoveryPlan';
import { buildCudyrRecoveryWorkbook } from '@/features/cudyr/recovery/cudyrRecoveryWorkbook';
import { decodeOfficialCudyrReport } from '@/services/cudyr/cudyrOfficialReport';
import { buildCudyrReport, cudyrReportTotals } from '@/services/cudyr/cudyrReportModel';
import type { ArchivedCudyrSupplement } from '@/services/cudyr/cudyrSupplementService';
import { supplementRequest } from '@/tests/fixtures/cudyrSupplementFixture';
import type { CudyrReportDataset } from '@/types/domain/cudyrReport';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';

describe('cudyrMonthlyIndicator', () => {
  describe('Monthly census CUDYR indicator', () => {
    it('uses Rapa Nui calendar today and includes a complete historical month', () => {
      expect(cudyrMonthlyIndicatorRange('2026-10-01', new Date('2026-10-10T02:00:00Z'))).toEqual({
        from: '2026-10-01',
        to: '2026-10-08',
      });
      expect(cudyrMonthlyIndicatorRange('2026-08-12', new Date('2026-10-10T20:00:00Z'))).toEqual({
        from: '2026-08-01',
        to: '2026-08-31',
      });
      expect(cudyrMonthlyIndicatorRange('2026-11-02', new Date('2026-10-10T20:00:00Z'))).toBeNull();
      expect(cudyrMonthlyIndicatorRange('2026-10-01', new Date('2026-10-01T20:00:00Z'))).toBeNull();
    });

    it('never counts today, excluded patients, or application windows still open', () => {
      const data = buildCudyrReport(confirmedReportInput());
      const row = data.rows[0];
      data.to = '2026-10-10';
      data.generatedAt = '2026-10-10T13:00:00Z';
      data.rows = [
        { ...row, date: '2026-10-08', applicationPending: false },
        {
          ...row,
          date: '2026-10-08',
          applicationPending: false,
          cudyrStatus: 'sin_registro_observado',
          evaluation: null,
        },
        { ...row, date: '2026-10-08', applicationPending: false, eligibility: 'no_elegible' },
        { ...row, date: '2026-10-09', applicationPending: true },
        { ...row, date: '2026-10-10', applicationPending: false },
      ];
      expect(buildCudyrMonthlyIndicator(data, new Date(data.generatedAt))).toMatchObject({
        percentage: 50,
        categorized: 1,
        eligible: 2,
        quality: 'Provisional',
      });
    });

    it('does not label incomplete coverage as official even when a saved snapshot exists', () => {
      const data = buildCudyrReport(confirmedReportInput());
      data.officialSnapshot = { version: 'synthetic', savedAt: data.generatedAt };
      data.issues = ['Lectura incompleta'];
      expect(buildCudyrMonthlyIndicator(data, new Date(data.generatedAt)).quality).toBe(
        'Provisional'
      );
    });
  });
});

describe('cudyrMonthlyVerification', () => {
  const archive = () =>
    ({ id: 'source', report: supplementRequest().report }) as ArchivedCudyrSupplement;
  const data = () =>
    ({
      from: '2026-10-01',
      to: '2026-10-31',
      rows: [
        {
          key: 'case',
          date: '2026-10-02',
          patientName: 'Paciente Sintético',
          rut: 'ID-TEST',
          clinicalEpisodeId: 'episode',
          evaluation: null,
        },
      ],
      issues: [],
      coverage: [],
    }) as unknown as CudyrReportDataset;
  describe('documentary monthly checks', () => {
    it('does not use report-level absence as evidence for a source patient cell', () => {
      const input = data();
      input.rows[0].monthlyEvidence = {
        reportId: 'source',
        sourceDate: '2026-10-03',
        checkedAt: '2026-11-02T18:00:00Z',
        state: 'absent',
      };
      input.rows[0].verifiedContext = {
        reviewedAt: '2026-11-02T18:00:00Z',
        reviewedBy: 'synthetic-reviewer',
        evidenceHashes: ['synthetic-hash'],
        applicationTimingBasis: 'assumed_before_0800',
        revision: 2,
        reason: 'Complete report query',
      };
      const checked = verifyCudyrMonthlySources(input, [archive()]);
      expect(checked.checks.some(check => check.date === '2026-10-03')).toBe(false);
    });
    it('keeps another source identity independent of reviewed whole-report absence', () => {
      const input = data(),
        source = archive();
      input.rows[0].patientName = 'Another patient';
      input.rows[0].rut = 'OTHER-DOCUMENT';
      input.rows[0].monthlyEvidence = {
        reportId: 'source',
        sourceDate: '2026-10-03',
        checkedAt: '2026-11-02T18:00:00Z',
        state: 'absent',
      };
      input.rows[0].verifiedContext = {
        reviewedAt: '2026-11-02T18:00:00Z',
        reviewedBy: 'synthetic-reviewer',
        evidenceHashes: ['synthetic-hash'],
        applicationTimingBasis: 'assumed_before_0800',
        revision: 2,
        reason: 'Complete report query',
      };
      expect(verifyCudyrMonthlySources(input, [source]).checks).toHaveLength(0);
    });
    it('does not hide October source absence because the patient appears in November', () => {
      const source = archive();
      source.report.month = '2026-11';
      source.report.patients[0].days = [
        {
          sourceDay: 5,
          sourceColumn: 5,
          sourceDate: '2026-11-05',
          originalValue: 'C2',
          category: 'C2',
          state: 'category',
        },
      ];
      const checks = verifyCudyrMonthlySources(data(), [source]).checks;
      expect(checks).toHaveLength(1);
      expect(checks[0]).toMatchObject({ key: 'hhr:case', state: 'incomplete' });
    });
    it('accepts an already linked day-one result at the next-month boundary', () => {
      const input = data(),
        source = archive();
      input.rows[0].date = '2026-10-31';
      input.rows[0].monthlyEvidence = {
        reportId: 'source',
        sourceDate: '2026-11-01',
        checkedAt: '2026-11-02T18:00:00Z',
        state: 'found',
      };
      source.report.month = '2026-11';
      source.report.patients[0].days = [
        {
          sourceDay: 1,
          sourceColumn: 12,
          sourceDate: '2026-11-01',
          originalValue: 'C2',
          category: 'C2',
          state: 'category',
        },
      ];
      const checked = verifyCudyrMonthlySources(input, [source]);
      expect(checked.unresolved).toBe(0);
      expect(checked.checks.some(c => c.key === 'hhr:case')).toBe(false);
    });
    it('keeps a month-end case pending when only the prior report contains the patient', () => {
      const input = data();
      input.rows[0].date = '2026-10-31';
      expect(
        verifyCudyrMonthlySources(input, [archive()]).checks.find(c => c.key === 'hhr:case')?.state
      ).toBe('incomplete');
    });
    it('does not include day one of this month without an original timestamp proving this month', () => {
      expect(
        verifyCudyrMonthlySources(data(), [archive()]).checks.some(c => c.date === '2026-10-01')
      ).toBe(false);
    });
    it('keeps found categories even without HHR episode and does not mutate clinical data', () => {
      const input = data();
      const before = JSON.stringify(input);
      const source = archive();
      source.report.patients[0].days[2] = {
        ...source.report.patients[0].days[2],
        category: 'C2',
        originalValue: 'C2',
        state: 'category',
      };
      const checked = verifyCudyrMonthlySources(input, [source]);
      expect(checked.checks.find(c => c.state === 'found')).toMatchObject({
        result: 'C2',
        needsReview: true,
      });
      expect(JSON.stringify(input)).toBe(before);
      expect(checked.censusIncomplete).toBe(true);
    });
    it('distinguishes a queried blank in observed stay from missing source and outside-stay blanks', () => {
      const checked = verifyCudyrMonthlySources(data(), [archive()]);
      expect(checked.checks.filter(c => c.state === 'empty').map(c => c.date)).toEqual([
        '2026-10-03',
      ]);
      expect(verifyCudyrMonthlySources(data(), []).checks[0].state).toBe('incomplete');
    });
    it('does not assign a shared RN document to a different person or episode', () => {
      const input = data();
      input.rows.push({
        ...input.rows[0],
        key: 'rn',
        patientName: 'RN de Paciente Sintético',
        clinicalEpisodeId: 'newborn',
      });
      const checked = verifyCudyrMonthlySources(input, [archive()]);
      expect(checked.checks.some(c => c.state === 'empty')).toBe(false);
      expect(checked.checks.filter(c => c.state === 'incomplete').length).toBeGreaterThan(0);
    });
    it('includes first day of next report without importing subsequent days into the previous month', () => {
      const source = archive();
      source.report.month = '2026-11';
      source.report.patients[0].days = [1, 2].map(n => ({
        sourceDay: n,
        sourceColumn: n,
        sourceDate: `2026-11-0${n}`,
        originalValue: 'C2',
        category: 'C2',
        state: 'category',
      }));
      const found = verifyCudyrMonthlySources(data(), [source]).checks.filter(
        c => c.state === 'found'
      );
      expect(found.map(c => c.date)).toEqual(['2026-11-01']);
      expect(found[0].needsReview).toBe(true);
    });
  });
  it('separates blank cells by episode/day when the patient was readmitted later', () => {
    const input = data();
    input.rows.push({
      ...input.rows[0],
      key: 'readmission',
      clinicalEpisodeId: 'second',
      date: '2026-10-10',
    });
    const checks = verifyCudyrMonthlySources(input, [archive()]).checks;
    expect(checks.find(c => c.date === '2026-10-03')).toMatchObject({
      state: 'empty',
      needsReview: false,
    });
  });
});

describe('cudyrOfficialReport', () => {
  const envelope = (report: unknown) => ({
    state: 'ready' as const,
    sourceVersion: 'source',
    version: createHash('sha256')
      .update(JSON.stringify(['source', report]))
      .digest('hex'),
    savedAt: '2026-10-09T10:00:00Z',
    report: gzipSync(JSON.stringify(report)).toString('base64'),
  });
  it('rejects unapproved ordinary reports even when their bytes match', async () => {
    await expect(
      decodeOfficialCudyrReport(envelope(buildCudyrReport(confirmedReportInput())))
    ).rejects.toThrow(/incompleto/);
  });
  it('detects mismatched or corrupted payload before calling it official', async () => {
    const reply = envelope(buildCudyrReport(confirmedReportInput()));
    reply.version = 'wrong';
    await expect(decodeOfficialCudyrReport(reply)).rejects.toThrow(/integridad/);
  });
  it('loads an approved month and reuses its known version without decoding again', async () => {
    const report = buildCudyrReport(confirmedReportInput());
    report.from = '2026-08-01';
    report.to = '2026-08-31';
    report.rows = [];
    report.coverage = Array.from({ length: 31 }, (_, i) => ({
      date: '2026-08-' + String(i + 1).padStart(2, '0'),
      state: 'disponible',
      lastSyncedAt: '',
      runId: '',
      reconstructionApproval: {
        approvedAt: '2026-10-08T18:00:00Z',
        approvedBy: 'Synthetic',
        reason: 'Reviewed',
      },
    }));
    const reply = envelope(report);
    const decoded = await decodeOfficialCudyrReport(reply);
    expect(decoded?.officialSnapshot?.version).toBe(reply.version);
    const unchanged = await decodeOfficialCudyrReport(
      { ...reply, state: 'unchanged', report: undefined },
      decoded!
    );
    expect(unchanged?.rows).toEqual([]);
  });

  it('removes optional undefined fields before callable transport so approval hashes stay identical', async () => {
    const service = await import('@/services/cudyr/cudyrFunctionsCall');
    const { guardAuthoringSession } = await import('@/services/session/authoringSession');
    const { saveOfficialCudyrReport } = await import('@/services/cudyr/cudyrOfficialReport');
    const report = buildCudyrReport(confirmedReportInput());
    report.from = '2026-08-01';
    report.to = '2026-08-31';
    report.rows = [];
    report.coverage = Array.from({ length: 31 }, (_, i) => ({
      date: '2026-08-' + String(i + 1).padStart(2, '0'),
      state: 'disponible',
      lastSyncedAt: '',
      runId: '',
      censusVerification: undefined,
      reconstructionApproval: {
        approvedAt: '2026-10-08T18:00:00Z',
        approvedBy: 'Synthetic',
        reason: 'Reviewed',
      },
    }));
    const call = vi.spyOn(service, 'callCudyrFunction').mockResolvedValue({ persisted: false });
    await expect(
      saveOfficialCudyrReport(report, 'source-version', guardAuthoringSession())
    ).rejects.toThrow('guardar');
    const sent = call.mock.calls[0][1] as { report: typeof report };
    expect('censusVerification' in sent.report.coverage[0]).toBe(false);
    expect(JSON.stringify(sent.report)).toBe(JSON.stringify(report));
    call.mockRestore();
  });

  it('bounds decompressed bytes before parsing a compact oversized payload', async () => {
    const reply = envelope({ padding: 'x'.repeat(8_000_001) });
    await expect(decodeOfficialCudyrReport(reply)).rejects.toThrow(/tamaño permitido/);
  });
});

describe('cudyrRecoveryPlan', () => {
  describe('targeted historical recovery worklist', () => {
    it('keeps a crib-to-MQ transition daily and excludes all CMA days', () => {
      const data = buildCudyrReport(reportInput());
      const original = data.rows[0];
      data.rows = [
        {
          ...original,
          key: 'crib',
          date: '2026-10-01',
          modality: 'cuna',
          eligibility: 'no_elegible',
          evaluation: null,
        },
        {
          ...original,
          key: 'mq',
          date: '2026-10-02',
          modality: 'hospitalizacion',
          eligibility: 'elegible',
          evaluation: null,
        },
        {
          ...original,
          key: 'cma',
          date: '2026-10-03',
          modality: 'cma',
          eligibility: 'no_elegible',
          evaluation: null,
        },
      ];
      const before = JSON.stringify(data),
        plan = buildCudyrRecoveryPlan(data);
      expect(plan).toHaveLength(1);
      expect(plan[0].rows.map(r => r.row.key)).toEqual(['mq']);
      expect(plan[0].needs).toEqual(['evaluation']);
      expect(JSON.stringify(data)).toBe(before);
    });
    it('does not merge readmissions or shared RN identifiers; inconsistent episodes cannot be opened', () => {
      const data = buildCudyrReport(reportInput()),
        row = data.rows[0];
      data.rows = [
        { ...row, evaluation: null },
        { ...row, key: 'readmission', clinicalEpisodeId: 'another', evaluation: null },
        {
          ...row,
          key: 'rn',
          clinicalEpisodeId: 'rn',
          patientName: 'RN sintético',
          evaluation: null,
        },
      ];
      expect(buildCudyrRecoveryPlan(data)).toHaveLength(3);
      data.rows.push({
        ...row,
        key: 'inconsistent',
        rut: 'different',
        clinicalEpisodeId: ` ${row.clinicalEpisodeId} `,
        evaluation: null,
      });
      expect(
        buildCudyrRecoveryPlan(data)
          .filter(c => c.episodeId === row.clinicalEpisodeId)
          .every(c => !c.canOpenEpisode)
      ).toBe(true);
    });
    it('does not enable an empty or whitespace-only episode', () => {
      const data = buildCudyrReport(reportInput());
      data.rows[0].clinicalEpisodeId = '  ';
      const plan = buildCudyrRecoveryPlan(data);
      expect(plan[0].canOpenEpisode).toBe(false);
      expect(plan[0].episodeId).toBe('');
    });
    it('resolves unknown eligibility first and never labels an absence not applied', () => {
      const data = buildCudyrReport(reportInput());
      data.rows[0].eligibility = 'por_revisar';
      data.rows[0].evaluation = null;
      expect(buildCudyrRecoveryPlan(data)[0].needs).toEqual(['eligibility']);
    });
    it('preserves manual HHR results and points to their original source', () => {
      const data = buildCudyrReport(confirmedReportInput());
      const plan = buildCudyrRecoveryPlan(data);
      expect(plan[0].needs).toEqual(['metadata']);
      expect(cudyrRecoveryGuidance(plan[0])).toContain('respaldo manual HHR');
      data.rows[0].evaluation!.author = 'Autora HHR';
      data.rows[0].evaluation!.recordedAt = '2026-10-02T20:00:00-05:00';
      expect(buildCudyrRecoveryPlan(data)).toEqual([]);
    });
    it('does not prioritize a missing technical ID when the author and original date are known', () => {
      const data = buildCudyrReport(confirmedReportInput());
      data.rows[0].evaluation = {
        ...data.rows[0].evaluation!,
        source: 'Eloísa · Gestión de Camas',
        author: 'Autora sintética',
        recordedAt: '2026-10-02T20:00:00-05:00',
        sourceEvaluationId: '',
      };
      expect(buildCudyrRecoveryPlan(data)).toEqual([]);
      data.rows[0].evaluation.author = '  ';
      expect(buildCudyrRecoveryPlan(data)[0].needs).toEqual(['metadata']);
    });
    it('retains original application dates across month boundaries and exports only the selected cases', async () => {
      const data = buildCudyrReport(reportInput());
      const row = data.rows[0];
      row.evaluation = {
        category: 'C2',
        source: 'Eloísa · Gestión de Camas',
        recordedAt: '2026-11-01T03:00:00-05:00',
        author: '',
        authorId: '',
        authorRole: '',
        sourceEvaluationId: 'known',
      };
      data.rows.push({ ...row, key: 'other', clinicalEpisodeId: 'other', rut: 'other' });
      const plan = buildCudyrRecoveryPlan(data);
      const workbook = await buildCudyrRecoveryWorkbook(data, [plan[0]]);
      const sheet = workbook.getWorksheet('Búsqueda dirigida')!;
      expect(sheet.rowCount).toBe(2);
      expect(sheet.getCell('N2').value).toBe('2026-11-01T03:00:00-05:00');
      expect(sheet.getCell('F2').value).toBe('Intermedia');
      expect(workbook.getWorksheet('Alcance')!.getCell('B2').value).toContain(
        'No es el reporte para Estadística'
      );
      await expect(buildCudyrRecoveryWorkbook(data, Array(21).fill(plan[0]))).rejects.toThrow(
        '20 casos'
      );
    });
  });
});

describe('cudyrReportAdmission', () => {
  describe('CUDYR admission evidence', () => {
    it('retains unconfirmed hospital rows for review without counting them, preserving them in daily export detail', async () => {
      const data = buildCudyrReport(
        reportInput({
          records: [reportRecord('2026-10-02', { R1: reportPatient({ admissionTime: '' }) })],
        })
      );
      expect(data.rows[0].hospitalAdmissionAt).toBe('');
      expect(data.rows[0].eligibility).toBe('por_revisar');
      expect(cudyrReportTotals(data.rows)).toMatchObject({
        eligible: 0,
        categorized: 0,
        review: 1,
      });
      const { buildCudyrEssentialWorkbook } =
        await import('@/features/cudyr/export/cudyrEssentialWorkbook');
      const { workbook } = await buildCudyrEssentialWorkbook(data);
      expect(workbook.getWorksheet('02-10-2026')!.getCell('I25').value).toBe('Por revisar');
    });
    it('uses daily demographic admission when historical bed movements are missing', () => {
      const data = buildCudyrReport(
        reportInput({
          records: [
            reportRecord('2026-10-02', {
              R1: reportPatient({
                admissionDate: '2026-10-02',
                admissionTime: '22:23',
              }),
            }),
          ],
          observations: [reportObservation()],
        })
      );
      const row = data.rows[0];
      expect(row.hospitalAdmissionAt).toBe('2026-10-03T03:23:00.000Z');
      expect(row.hospitalAdmissionSource).toContain('Datos demográficos');
      expect(row.cudyrStatus).toBe('registrado');
      expect(row.eligibility).toBe('no_elegible');
      expect(row.eligibilityReason).toContain('menor de 8 horas');
      expect(cudyrReportTotals(data.rows)).toMatchObject({
        eligible: 0,
        categorized: 0,
        excluded: 1,
      });
    });
    it('counts an eligible daily admission without requiring a second download from Eloísa', () => {
      const data = buildCudyrReport(reportInput());
      expect(data.rows[0].hospitalAdmissionSource).toContain('Censo HHR');
      expect(cudyrReportTotals(data.rows)).toMatchObject({
        eligible: 1,
        categorized: 1,
        review: 0,
      });
    });
  });
});
