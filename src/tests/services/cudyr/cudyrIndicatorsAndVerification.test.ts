import {
  confirmedReportInput,
  reportInput,
  reportObservation,
  reportPatient,
  reportRecord,
} from './reportFixtures';
import {
  buildCudyrEssentialWorkbook,
  validateCudyrWorkbookTotals,
} from '@/features/cudyr/export/cudyrEssentialWorkbook';
import {
  buildCudyrMonthlyIndicator,
  cudyrIndicatorAnnual,
  cudyrIndicatorFirstSync,
  cudyrIndicatorMonths,
  cudyrMonthlyIndicatorRange,
} from '@/features/cudyr/indicator/cudyrMonthlyIndicator';
import type { CudyrIndicatorRead } from '@/features/cudyr/indicator/cudyrMonthlyIndicator';
import { verifyCudyrMonthlySources } from '@/features/cudyr/recovery/cudyrMonthlyVerification';
import { cudyrExclusionSummary } from '@/features/cudyr/report/cudyrExclusionSummary';
import { decodeOfficialCudyrReport } from '@/features/cudyr/services/cudyrOfficialReport';
import { buildCudyrReport, cudyrReportTotals } from '@/services/cudyr/cudyrReportModel';
import type { ArchivedCudyrSupplement } from '@/services/cudyr/cudyrSupplementService';
import { supplementRequest } from '@/tests/fixtures/cudyrSupplementFixture';
import type { CudyrDailyExclusion } from '@/types/domain/cudyrExclusion';
import type { CudyrReportDataset } from '@/types/domain/cudyrReport';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';

describe('cudyrEssentialWorkbook', () => {
  const exclusion: CudyrDailyExclusion = {
    id: 'decision',
    date: '2026-10-02',
    clinicalEpisodeId: 'synthetic-episode',
    revision: 1,
    operationId: 'operation',
    reason: 'not_hospitalized',
    note: 'Salida física verificada, pendiente regularización.',
    source: 'manual',
    updatedAt: '2026-10-03T10:00:00Z',
    updatedBy: { uid: 'user', name: 'Revisor', email: '', role: 'admin' },
  };

  describe('essential CUDYR export and daily exclusions', () => {
    it('retains the original author and statistical validity without an origin column', async () => {
      const data = buildCudyrReport(confirmedReportInput({ records: [reportRecord()] }));
      data.rows[0].monthlyEvidence = {
        reportId: 'report',
        sourceDate: '2026-10-03',
        checkedAt: '2026-10-08T18:00:00Z',
        state: 'found',
      };
      const author = data.rows[0].evaluation!.author;
      const { workbook } = await buildCudyrEssentialWorkbook(data);
      expect(workbook.getWorksheet('02-10-2026')!.columnCount).toBe(10);
      expect(workbook.getWorksheet('02-10-2026')!.getCell('G25').value).toContain(author);
      expect(cudyrReportTotals(data.rows).categorized).toBe(1);
    });

    it('limits a manual exclusion to its episode and day, retaining results for review', async () => {
      const data = buildCudyrReport(
        confirmedReportInput({
          exclusions: [exclusion],
          records: [
            reportRecord(),
            reportRecord('2026-10-03'),
            reportRecord('2026-10-02', {
              NEO1: reportPatient({
                bedId: 'NEO1',
                clinicalEpisodeId: 'second',
                patientName: 'Segundo sintético',
              }),
            }),
          ],
        })
      );
      const excluded = data.rows.find(
        row => row.date === exclusion.date && row.clinicalEpisodeId === exclusion.clinicalEpisodeId
      )!;
      expect(excluded.eligibility).toBe('no_elegible');
      expect(excluded.evaluation).not.toBeNull();
      expect(cudyrReportTotals(data.rows)).toMatchObject({
        eligible: 2,
        excluded: 1,
        categorized: 2,
      });
      const { workbook } = await buildCudyrEssentialWorkbook(data);
      expect(workbook.worksheets.map(s => s.name)).toEqual([
        'Resumen CUDYR Mensual',
        '01-10-2026',
        '02-10-2026',
        '03-10-2026',
        '04-10-2026',
      ]);
      const detail = workbook.getWorksheet('02-10-2026')!;
      expect(detail.rowCount).toBe(26);
      expect(detail.columnCount).toBe(10);
      expect(detail.getCell('C25').value).toBe('Segundo sintético');
      expect(detail.getCell('I26').value).toBe('No elegible');
      expect(detail.getCell('H26').value).toBe('Registrado');
      expect(detail.getCell('B19').value).toBe(1);
      expect(detail.getCell('B20').value).toBe(1);
      expect(data.rows).toHaveLength(3);
    });

    it('withdraws manual decisions by recalculating automatic eligibility, never forcing eligibility', () => {
      const data = buildCudyrReport(
        reportInput({
          exclusions: [{ ...exclusion, reason: null }],
          records: [reportRecord('2026-10-02', { R1: reportPatient({ bedMode: 'Cuna' }) })],
        })
      );
      expect(data.rows[0].eligibility).toBe('no_elegible');
      expect(data.rows[0].eligibilityReason).toContain('Cuna');
    });

    it('refuses an incomplete read and leaves missing scores blank', async () => {
      const data = buildCudyrReport(confirmedReportInput({ records: [reportRecord()] }));
      data.rows[0].evaluation!.dependencyScore = null;
      const { workbook } = await buildCudyrEssentialWorkbook(data);
      expect(workbook.getWorksheet('02-10-2026')!.getCell('E25').value).toBe(
        data.rows[0].evaluation!.category
      );
      await expect(
        buildCudyrEssentialWorkbook({ ...data, issues: ['Exclusions unavailable'] })
      ).rejects.toThrow('lectura');
    });
  });

  it('exports approved reconstructed days as official without requiring the historical reports to match', async () => {
    const data = buildCudyrReport(confirmedReportInput({ records: [reportRecord()] }));
    data.rows[0].monthlyEvidence = {
      reportId: 'source',
      sourceDate: '2026-10-03',
      checkedAt: '2026-10-08T20:00:00Z',
      state: 'found',
    };
    data.coverage.forEach(day => {
      day.censusVerification = {
        state: 'mismatch',
        missing: 1,
        extra: 0,
        reason: 'Informe histórico incompleto',
      };
      day.reconstructionApproval = {
        approvedAt: '2026-10-08T20:00:00Z',
        approvedBy: 'Responsable',
        reason: 'Reconstrucción aprobada',
      };
    });
    const { workbook } = await buildCudyrEssentialWorkbook(data);
    expect(workbook.getWorksheet('02-10-2026')!.getCell('A2').value).toBe('Oficial');
  });

  describe('export arithmetic and operational safeguards', () => {
    const dates = ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04'];
    it.each([
      ['Resumen CUDYR Mensual', 'B20'],
      ['Resumen CUDYR Mensual', 'B21'],
      ['Resumen CUDYR Mensual', 'B22'],
      ['02-10-2026', 'B19'],
      ['02-10-2026', 'B20'],
      ['02-10-2026', 'D4'],
      ['02-10-2026', 'B16'],
      ['02-10-2026', 'C16'],
      ['02-10-2026', 'D16'],
    ])('blocks a corrupted total in %s %s', async (name, address) => {
      const data = buildCudyrReport(confirmedReportInput());
      const { workbook } = await buildCudyrEssentialWorkbook(data);
      workbook.getWorksheet(name)!.getCell(address).value = 999;
      expect(() => validateCudyrWorkbookTotals(workbook, data, dates)).toThrow('no coinciden');
    });

    it('keeps a sick newborn in its own hospital classification and excludes a healthy crib', async () => {
      const data = buildCudyrReport(
        confirmedReportInput({
          records: [
            reportRecord('2026-10-02', {
              R1: reportPatient({
                bedMode: 'Cuna',
                clinicalEpisodeId: 'healthy-rn',
                patientName: 'RN sano sintético',
              }),
              NEO1: reportPatient({
                bedId: 'NEO1',
                clinicalEpisodeId: 'sick-rn',
                patientName: 'RN hospitalizado sintético',
              }),
            }),
          ],
        })
      );
      expect(cudyrReportTotals(data.rows)).toMatchObject({
        eligible: 1,
        categorized: 1,
        excluded: 1,
      });
      const { workbook } = await buildCudyrEssentialWorkbook(data);
      const summary = workbook.getWorksheet('Resumen CUDYR Mensual')!;
      expect(summary.getCell('A24').text).toContain('1 / 1 pacientes-día elegibles = 100%');
      const sheet = workbook.getWorksheet('02-10-2026')!;
      expect(sheet.rowCount).toBe(26);
      expect(sheet.getCell('B19').value).toBe(1);
      expect(sheet.getCell('C25').text).toBe('RN hospitalizado sintético');
      expect(sheet.getCell('I26').text).toBe('No elegible');
    });

    it('keeps the application window outside totals and does not report zero percent without eligible days', async () => {
      const data = buildCudyrReport(confirmedReportInput({ generatedAt: '2026-10-03T08:00:00Z' }));
      expect(data.rows[0].applicationPending).toBe(true);
      const { workbook } = await buildCudyrEssentialWorkbook(data);
      const summary = workbook.getWorksheet('Resumen CUDYR Mensual')!;
      expect(summary.getCell('B22').result).toBe('');
      expect(summary.getCell('A24').text).toContain('Sin pacientes-día elegibles');
      expect(workbook.getWorksheet('02-10-2026')!.getCell('B19').value).toBeNull();
    });
  });
});

describe('cudyrExclusionSummary', () => {
  it('counts excluded patient-days independently of recorded CUDYR and distinct people', () => {
    const row = buildCudyrReport(confirmedReportInput()).rows[0];
    const rows = [
      { ...row, key: 'one', eligibility: 'no_elegible' as const, modality: 'uea' as const },
      {
        ...row,
        key: 'two',
        date: '2026-10-03',
        eligibility: 'no_elegible' as const,
        modality: 'hospitalizacion' as const,
        eligibilityReason: 'Hospitalización menor de 8 horas',
      },
      {
        ...row,
        key: 'rn',
        clinicalEpisodeId: 'newborn',
        patientName: 'RN sintético',
        eligibility: 'no_elegible' as const,
        modality: 'cuna' as const,
      },
      {
        ...row,
        key: 'discharge',
        eligibility: 'no_elegible' as const,
        resolvedSystemDeparture: true,
      },
      {
        ...row,
        key: 'open',
        eligibility: 'no_elegible' as const,
        modality: 'uea' as const,
        applicationPending: true,
      },
      { ...row, key: 'eligible', eligibility: 'elegible' as const },
    ];
    const result = cudyrExclusionSummary(rows);
    expect(result.patientDays).toBe(4);
    expect(result.patients).toBe(2);
    expect(result.withCudyr).toBe(4);
    expect(result.groups.map(g => g.key)).toEqual(['uea', 'cuna', 'under_eight_hours']);
  });

  it('separates CMA locations and retains unknown location without guessing', () => {
    const row = buildCudyrReport(confirmedReportInput()).rows[0];
    const result = cudyrExclusionSummary(
      ['Pabellón-R1 CMA', 'CMA R1 Hospitalizados', 'CMA'].map((bedName, i) => ({
        ...row,
        key: String(i),
        bedName,
        modality: 'cma',
        eligibility: 'no_elegible',
      }))
    );
    expect(result.groups.map(g => g.key)).toEqual(['cma_pabellon', 'cma_hospitalizados', 'cma']);
  });
});

describe('cudyrIndicatorHistory', () => {
  const read = (
    categorized: number,
    eligible: number,
    patch: Partial<CudyrIndicatorRead> = {}
  ): CudyrIndicatorRead => ({
    summary: {
      percentage: Math.round((100 * categorized) / eligible),
      categorized,
      eligible,
      through: '2026-09-30',
      quality: 'Oficial',
    },
    busy: false,
    error: '',
    ...patch,
  });

  describe('Compact CUDYR history', () => {
    it('starts in August 2026 and uses the Rapa Nui month, excluding future months', () => {
      expect(cudyrIndicatorMonths(new Date('2026-10-01T02:00:00Z'))).toEqual([
        '2026-08',
        '2026-09',
      ]);
      expect(cudyrIndicatorMonths(new Date('2026-10-10T20:00:00Z'))).toEqual([
        '2026-08',
        '2026-09',
        '2026-10',
      ]);
      expect(cudyrIndicatorMonths(new Date('2026-07-31T20:00:00Z'))).toEqual([]);
    });

    it('weights by patient-days and stops at the consulted month', () => {
      const reads = { '2026-09': read(9, 10), '2026-10': read(50, 100), '2026-11': read(0, 100) };
      expect(cudyrIndicatorAnnual(Object.keys(reads), '2026-10', reads)).toMatchObject({
        percentage: 54,
        categorized: 59,
        eligible: 110,
        missing: false,
        provisional: false,
      });
      expect(cudyrIndicatorAnnual(Object.keys(reads), '2026-09', reads).percentage).toBe(90);
    });

    it('never presents a missing month as zero or a complete annual figure', () => {
      expect(
        cudyrIndicatorAnnual(['2026-09', '2026-10'], '2026-10', { '2026-10': read(50, 100) })
      ).toMatchObject({ percentage: null, missing: true, busy: true });
      expect(
        cudyrIndicatorAnnual(['2026-09', '2026-10'], '2026-10', {
          '2026-09': read(9, 10, { error: 'Sin conexión' }),
          '2026-10': read(50, 100),
        })
      ).toMatchObject({ percentage: 54, error: true });
    });

    it('resets at January and handles no eligible patients', () => {
      const reads = { '2026-12': read(90, 100), '2027-01': read(1, 2) };
      expect(cudyrIndicatorAnnual(Object.keys(reads), '2027-01', reads)).toMatchObject({
        percentage: 50,
        from: '2027-01',
      });
      expect(
        cudyrIndicatorAnnual(['2027-01'], '2027-01', { '2027-01': read(0, 0) }).percentage
      ).toBeNull();
      expect(cudyrIndicatorAnnual([], '2027-01', {}).missing).toBe(false);
    });
  });
});

describe('cudyrIndicatorRefresh', () => {
  describe('first clinical sync marker for the compact indicator', () => {
    it('retains the same-month marker when record metadata disappears or a later sync finishes', () => {
      expect(
        cudyrIndicatorFirstSync('marker-a:1', '2026-10', '2026-10-10', '2026-10-10T20:00:00Z')
      ).toBe('2026-10-10T20:00:00Z');
      expect(cudyrIndicatorFirstSync('marker-a:1', '2026-10', '2026-10-10', '')).toBe(
        '2026-10-10T20:00:00Z'
      );
      expect(
        cudyrIndicatorFirstSync('marker-a:1', '2026-10', '2026-10-10', '2026-10-10T22:00:00Z')
      ).toBe('2026-10-10T20:00:00Z');
    });

    it('does not reuse another account, session, month or Rapa Nui day', () => {
      const sync = '2026-10-11T04:30:00Z'; // October 10 in Rapa Nui.
      expect(cudyrIndicatorFirstSync('marker-b:1', '2026-10', '2026-10-10', sync)).toBe(sync);
      expect(cudyrIndicatorFirstSync('marker-b:1', '2026-09', '2026-10-10', '')).toBe('');
      expect(cudyrIndicatorFirstSync('marker-c:1', '2026-10', '2026-10-10', '')).toBe('');
      expect(cudyrIndicatorFirstSync('marker-b:2', '2026-10', '2026-10-10', '')).toBe('');
      expect(cudyrIndicatorFirstSync('marker-b:1', '2026-10', '2026-10-11', sync)).toBe('');
    });
  });
});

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
    const { saveOfficialCudyrReport } =
      await import('@/features/cudyr/services/cudyrOfficialReport');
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
