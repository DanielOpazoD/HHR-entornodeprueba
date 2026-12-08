import {
  confirmedReportInput,
  reportInput,
  reportObservation,
  reportPatient,
  reportRecord,
} from './reportFixtures';
import { buildCudyrEssentialWorkbook } from '@/features/cudyr/export/cudyrEssentialWorkbook';
import { buildCudyrMonthlyIndicator } from '@/features/cudyr/indicator/cudyrMonthlyIndicator';
import { cudyrArchiveCoverage } from '@/services/cudyr/cudyrArchiveCoverage';
import { parseCudyrDischargeReport } from '@/services/cudyr/cudyrDischargeReportParser';
import { applyCudyrMonthlySources } from '@/services/cudyr/cudyrMonthlyProjection';
import { buildCudyrReport, cudyrReportTotals } from '@/services/cudyr/cudyrReportModel';
import { readCudyrWorkbookMatrix } from '@/services/cudyr/cudyrSupplementBinary';
import type { ArchivedCudyrSupplement } from '@/services/cudyr/cudyrSupplementService';
import { supplementRequest } from '@/tests/fixtures/cudyrSupplementFixture';
import type { CudyrDailyExclusion } from '@/types/domain/cudyrExclusion';
import type { CudyrSourceEvaluation as Evaluation } from '@/types/domain/cudyrHistory';
import type { DischargeData } from '@/types/domain/movements';
import { Workbook } from 'exceljs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { utils, write } from 'xlsx';

describe('cudyrContingencyReplay', () => {
  it('preserves 13/13 through repeated blank monthly imports and the authorized eighth-hour exception', () => {
    const beds = [
      'R1',
      'R2',
      'R3',
      'R4',
      'NEO1',
      'NEO2',
      'H1C2',
      'H2C1',
      'H3C2',
      'H4C2',
      'H5C2',
      'H6C1',
      'H6C2',
    ];
    const patients = Object.fromEntries(
      beds.map((bedId, index) => [
        bedId,
        reportPatient({
          bedId,
          rut: `synthetic-${index}`,
          clinicalEpisodeId: `episode-${index}`,
          patientName: `Paciente Sintético ${index}`,
          cudyr: undefined,
          evaluationScores: {
            cudyr: {
              category: 'C2',
              source: 'HHR · ajuste administrativo',
              recordedDate: '2026-10-12',
              adjustmentReason: 'Contingencia de internet documentada',
              adjustmentEvidence: 'audit/synthetic',
            },
          },
        }),
      ])
    );
    patients.H1C1 = reportPatient({
      bedId: 'H1C1',
      clinicalEpisodeId: 'recent-episode',
      rut: 'recent-synthetic',
      patientName: 'Ingreso reciente sintético',
      cudyr: undefined,
      admissionDate: '2026-10-12',
      admissionTime: '16:36',
    });
    const input = confirmedReportInput({
      from: '2026-10-12',
      to: '2026-10-12',
      generatedAt: '2026-10-18T18:00:00Z',
      records: [reportRecord('2026-10-12', patients)],
      observations: [],
      captures: [],
      exclusions: [
        {
          id: 'exclusion',
          date: '2026-10-12',
          clinicalEpisodeId: 'recent-episode',
          revision: 1,
          operationId: 'synthetic',
          reason: 'under_eight_hours',
          source: 'manual',
          note: 'Ingreso 18:00 validado para CUDYR; se conserva el ingreso censal.',
          updatedAt: '2026-10-18T18:00:00Z',
          updatedBy: {
            uid: 'reviewer',
            name: 'Revisor',
            email: 'synthetic@example.test',
            role: 'admin',
          },
        },
      ],
      sourcePolicy: 'eloisa_only',
    });
    const report = supplementRequest().report;
    const template = report.patients[0];
    report.patients = Object.values(patients).map(p => ({
      ...template,
      patientName: p.patientName,
      document: p.rut,
      days: template.days.map(d => ({
        ...d,
        category: null,
        originalValue: '',
        state: 'blank' as const,
      })),
    }));
    const source = {
      id: 'blank-source',
      bytesVerified: true,
      month: '2026-10',
      report,
      importedAt: '2026-10-18T18:00:00Z',
      capture: { source: 'extension_monthly_report', observedAt: '2026-10-18T18:00:00Z' },
    } as ArchivedCudyrSupplement;
    let data = buildCudyrReport(input);
    for (let attempt = 0; attempt < 3; attempt++) {
      data = applyCudyrMonthlySources(data, [source]);
      expect(cudyrReportTotals(data.rows)).toMatchObject({ eligible: 13, categorized: 13 });
      expect(data.rows.find(r => r.clinicalEpisodeId === 'recent-episode')?.eligibility).toBe(
        'no_elegible'
      );
      expect(input.records[0].beds.H1C1.admissionTime).toBe('16:36');
    }
  });
});

describe('cudyrDischargeReportParser', () => {
  const header = [
    'Servicio',
    'Cama',
    '',
    'Nombre Paciente',
    '',
    '',
    'N° Ident.',
    'Edad',
    'Estadía (d)',
    'Destino de Alta',
    'Motivo de Alta',
    'Fecha Egreso',
    '',
    'Diagnóstico Ingreso',
  ];
  const row = [
    'MQ',
    'R1',
    '',
    'Paciente Sintético',
    '',
    '',
    'ID-TEST',
    '30',
    '2',
    '',
    '',
    '20-07-2026  13:45',
    '',
    'Diagnóstico sintético',
  ];
  const matrix = () => ({
    sheet: 'Synthetic',
    rows: [
      ['MINISTERIO DE SALUD', 'Fecha Hora Impresión: 01-08-2026 12:00'],
      ['Lista de Pacientes con Alta Administrativa por Rango de Fecha'],
      ['Desde: 01-07-2026 Hasta: 31-07-2026'],
      header,
      row,
      header,
      row,
    ],
  });
  describe('administrative discharge documentary parser', () => {
    it('preserves repeated patient rows while excluding repeated headers and normalizing dates', () => {
      expect(parseCudyrDischargeReport(matrix())).toMatchObject({
        from: '2026-07-01',
        to: '2026-07-31',
        rows: [
          { sourceRow: 5, date: '2026-07-20', time: '13:45', bed: 'R1' },
          { sourceRow: 7, date: '2026-07-20', time: '13:45' },
        ],
      });
    });
    it.each(['31-02-2026 12:00', '20-07-2026 25:00', '01-08-2026 12:00', '20-07-2026'])(
      'rejects invalid, out-of-period and incomplete dates: %s',
      at => {
        const m = matrix();
        m.rows[4] = [...row];
        m.rows[4][11] = at;
        expect(() => parseCudyrDischargeReport(m)).toThrow();
      }
    );
    it('rejects unknown rows rather than silently claiming complete coverage', () => {
      const m = matrix();
      m.rows.push(['unknown footer']);
      expect(() => parseCudyrDischargeReport(m)).toThrow();
    });
    it('reads a real BIFF container through the shared size/formula boundary', () => {
      const book = utils.book_new();
      utils.book_append_sheet(book, utils.aoa_to_sheet(matrix().rows), 'Synthetic');
      expect(
        parseCudyrDischargeReport(
          readCudyrWorkbookMatrix(write(book, { type: 'array', bookType: 'biff8' }))
        )
      ).toHaveProperty('rows.length', 2);
      book.Sheets.Synthetic.A5 = { t: 'n', v: 1, f: '1+1' };
      expect(() =>
        readCudyrWorkbookMatrix(write(book, { type: 'array', bookType: 'xlsx' }))
      ).toThrow(/fórmulas/);
    });
  });
});

describe('cudyrDuplicateApplication', () => {
  // Sources pass through the real archive validator, with its real event and observation keys.
  const { parseArchiveRequest, evaluationKey, observationKey, owningCensusDate } = createRequire(
    import.meta.url
  )('../../../../functions/lib/cudyr/cudyrHistoryContract.js');

  const items = [1, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1].map((value, index) => ({
    fieldId: String(index + 1),
    label: 'Ítem ' + (index + 1),
    typeId: index < 6 ? 1 : 2,
    value: String(value),
  }));
  const source = (id: string, patch: Partial<Evaluation> = {}): Evaluation => ({
    ...reportObservation().evaluation,
    items: structuredClone(items),
    authorRoleId: '2',
    sourceEvaluationId: id,
    sourceVersion: 'v-' + id,
    ...patch,
  });
  const archived = (entries: Evaluation[]) =>
    parseArchiveRequest({
      schemaVersion: 1,
      authorityDate: '2026-10-02',
      runId: 'synthetic',
      evaluations: entries,
    }).evaluations.map((evaluation: Evaluation) =>
      reportObservation({
        evaluation,
        censusDate: owningCensusDate(evaluation.recordedAt),
        eventKey: evaluationKey('synthetic', evaluation),
        id: observationKey('synthetic', evaluation),
      })
    ) as ReturnType<typeof reportObservation>[];
  const report = (observations: ReturnType<typeof archived>) =>
    applyCudyrMonthlySources(
      buildCudyrReport(confirmedReportInput({ sourcePolicy: 'eloisa_only', observations })),
      []
    );
  const summary = (data: ReturnType<typeof report>) => {
    const row = data.rows[0]!;
    const { eligible, categorized } = buildCudyrMonthlyIndicator(data, new Date(data.generatedAt));
    return {
      status: row.cudyrStatus,
      category: row.evaluation?.category ?? null,
      count: row.evaluationCount,
      eligible,
      categorized,
    };
  };
  const REVIEW = { status: 'por_revisar', category: null, categorized: 0 };

  describe('CUDYR application saved several times in the source (CUD-11)', () => {
    it('counts an identical triple save once and keeps every archived copy', () => {
      const data = report(archived(['1', '2', '3'].map(id => source(id))));
      expect(summary(data)).toMatchObject({
        status: 'registrado',
        category: 'C2',
        count: 1,
        eligible: 1,
        categorized: 1,
      });
      expect(data.observations).toHaveLength(3);
    });

    it('keeps any differing item, score, category, author or role field and invalid times in review', () => {
      const cases: [string, Partial<Evaluation>][] = [
        ['category', { category: 'C3' }],
        ['dependency', { dependencyScore: 10 }],
        ['risk', { riskScore: 9 }],
        ['authorId', { authorId: 'other' }],
        ['author', { author: 'Otra persona' }],
        ['roleId', { authorRoleId: '1' }],
        ['role', { authorRole: 'Médico' }],
        ['fieldId', { items: items.map((x, i) => (i === 2 ? { ...x, fieldId: '15' } : x)) }],
        ...items.map((_, k): [string, Partial<Evaluation>] => [
          'item-' + k,
          { items: items.map((x, i) => (i === k ? { ...x, value: '3' } : x)) },
        ]),
      ];
      for (const [key, patch] of cases)
        expect(
          summary(report(archived([source('a'), source('b'), source('c', patch)]))),
          key
        ).toMatchObject(REVIEW);
      for (const time of ['', 'invalid']) {
        const observations = archived([source('a'), source('b')]);
        observations.forEach(o => {
          o.evaluation.recordedAt = time;
        });
        expect(summary(report(observations)), time).toMatchObject(REVIEW);
      }
    });

    it('keeps annulled applications and their versions in the archive', () => {
      for (const [key, events] of Object.entries({
        'one-live-one-void': [source('a'), source('b', { isDeleted: true })],
        'two-live-one-void': [source('a'), source('b', { isDeleted: true }), source('c')],
        'void-revision': [
          source('a'),
          source('a', { sourceVersion: 'void', isDeleted: true }),
          source('b'),
        ],
        'all-void': [source('a', { isDeleted: true }), source('b', { isDeleted: true })],
      })) {
        const data = report(archived(events));
        expect(data.rows[0]!.warnings.join(' '), key).toContain('anulada');
        expect(data.observations.filter(x => x.evaluation.isDeleted)).toHaveLength(
          events.filter(x => x.isDeleted).length
        );
        expect(summary(data).category, key).toBe(key === 'all-void' ? null : 'C2');
      }
    });

    it('keeps review when two items swap clinical dimension with equal totals', () => {
      const swapped = items.map(x =>
        x.fieldId === '1' ? { ...x, typeId: 2 } : x.fieldId === '7' ? { ...x, typeId: 1 } : x
      );
      const data = report(archived([source('a'), source('b', { items: swapped })]));
      expect(summary(data)).toMatchObject({ ...REVIEW, count: 2 });
    });

    it('compares every archived version, not only the fullest one', () => {
      const swapped = items.map(x =>
        x.fieldId === '1' ? { ...x, typeId: 2 } : x.fieldId === '7' ? { ...x, typeId: 1 } : x
      );
      const events = [
        source('a'),
        source('a', { sourceVersion: 'v2', items: swapped }),
        source('b'),
      ];
      expect(summary(report(archived(events)))).toMatchObject({ ...REVIEW, count: 2 });
    });

    it('keeps review when archived versions identify two different authors', () => {
      const events = ['a', 'b'].flatMap(id => [
        source(id, {
          author: '',
          authorId: 'author-' + id,
          authorRoleId: '',
          authorRole: '',
          sourceVersion: 'v1',
        }),
        source(id, { author: '', authorId: '', sourceVersion: 'v2' }),
      ]);
      expect(summary(report(archived(events)))).toMatchObject({ ...REVIEW, count: 2 });
    });

    it('keeps review when no author is documented for either event', () => {
      const events = ['a', 'b'].map(id => source(id, { authorId: '', author: '' }));
      expect(summary(report(archived(events)))).toMatchObject({ ...REVIEW, count: 2 });
    });

    it('keeps review when the role is not documented for either event', () => {
      const events = ['a', 'b'].map(id => source(id, { authorRoleId: '', authorRole: '' }));
      expect(summary(report(archived(events)))).toMatchObject({ ...REVIEW, count: 2 });
    });
  });
});

describe('cudyrEpisodelessExclusion', () => {
  const DAY = '2026-10-02';
  const DISCHARGE_ID = `rayen-egreso:P123456785:${DAY}`;
  const now = new Date('2026-10-05T15:00:00Z');
  const discharge = (patch: Partial<DischargeData> = {}): DischargeData => ({
    id: DISCHARGE_ID,
    bedName: '',
    bedId: '',
    bedType: '',
    patientName: 'Paciente Pasaporte Sintético',
    rut: 'P123456785',
    diagnosis: '',
    time: '03:10',
    status: 'Vivo',
    ...patch,
  });
  const exclusion = (patch: Partial<CudyrDailyExclusion> = {}): CudyrDailyExclusion => ({
    id: 'a'.repeat(64),
    date: DAY,
    clinicalEpisodeId: '',
    dischargeId: DISCHARGE_ID,
    revision: 1,
    operationId: '00000000-0000-4000-8000-000000000001',
    reason: 'under_eight_hours',
    note: 'Revisado en la ficha de origen.',
    source: 'manual',
    updatedAt: '2026-10-05T14:00:00Z',
    updatedBy: {
      uid: 'reviewer',
      name: 'Revisora',
      email: 'r@example.com',
      role: 'nurse_hospital',
    },
    ...patch,
  });
  const report = (exclusions: CudyrDailyExclusion[], beds = {}) =>
    buildCudyrReport(
      reportInput({
        from: DAY,
        to: DAY,
        records: [{ ...reportRecord(DAY, beds), discharges: [discharge()] }],
        exclusions,
        coverage: [{ date: DAY, state: 'disponible', lastSyncedAt: '', runId: '' }],
      })
    );

  describe('daily exception on a discharge row without episode', () => {
    it('keeps the day pending until a person excludes that exact discharge, then verifies it', () => {
      const before = report([]);
      expect(before.rows).toHaveLength(1);
      expect(before.rows[0]).toMatchObject({ clinicalEpisodeId: '', eligibility: 'por_revisar' });
      expect(cudyrArchiveCoverage(before, now)[0].state).toBe('pending');

      const after = report([exclusion()]);
      expect(after.rows[0]).toMatchObject({
        eligibility: 'no_elegible',
        exclusion: { dischargeId: DISCHARGE_ID, reason: 'under_eight_hours' },
      });
      expect(cudyrArchiveCoverage(after, now)[0].state).toBe('complete');
    });

    it('never attaches to another discharge, another day, a withdrawn decision or an episode row', () => {
      for (const other of [
        exclusion({ dischargeId: `rayen-egreso:bed-R2:${DAY}` }),
        exclusion({ date: '2026-10-03' }),
        exclusion({ reason: null }),
      ])
        expect(report([other]).rows[0].eligibility).toBe('por_revisar');
      // An episode row is never matched by a discharge-keyed decision, nor by an empty episode.
      const withEpisode = report([exclusion()], { R1: reportPatient() });
      const episodeRow = withEpisode.rows.find(
        row => row.clinicalEpisodeId === 'synthetic-episode'
      );
      expect(episodeRow?.exclusion).toBeUndefined();
    });
  });
});

describe('cudyrEssentialLayout', () => {
  const sample = () => {
    const data = buildCudyrReport(confirmedReportInput());
    const base = data.rows[0];
    base.evaluation!.category = 'C2';
    data.rows = [
      { ...base, key: 'one', date: '2026-10-01', patientName: 'Primera sintética' },
      { ...base, key: 'two', date: '2026-10-02', group: 'media' as const },
      ...Array.from({ length: 3 }, (_, i) => ({
        ...base,
        key: 'missing-' + i,
        date: '2026-10-02',
        patientName: `Sin registro ${i}`,
        cudyrStatus: 'sin_registro_observado' as const,
        evaluation: null,
      })),
      {
        ...base,
        key: 'excluded',
        date: '2026-10-02',
        eligibility: 'no_elegible' as const,
        eligibilityReason: 'Cuna RN sano',
        modality: 'cuna' as const,
      },
      {
        ...base,
        key: 'excluded-empty',
        date: '2026-10-02',
        eligibility: 'no_elegible' as const,
        eligibilityReason: 'CMA',
        modality: 'cma' as const,
        evaluation: null,
      },
    ];
    return data;
  };

  describe('monthly CUDYR format and calculation reconciliation', () => {
    it('roundtrips daily detail and weighted monthly totals in the legacy grid', async () => {
      const data = sample();
      const expected = cudyrReportTotals(data.rows);
      expect(expected).toMatchObject({ eligible: 5, categorized: 2, excluded: 2 });
      const { workbook: built } = await buildCudyrEssentialWorkbook(data);
      const workbook = new Workbook();
      await workbook.xlsx.load(await built.xlsx.writeBuffer());
      const summary = workbook.getWorksheet('Resumen CUDYR Mensual')!;
      const day = workbook.getWorksheet('02-10-2026')!;
      expect(summary.rowCount).toBe(26);
      expect(summary.getCell('A24').value).toBe(
        '2 / 5 pacientes-día elegibles = 40%. Acumulado ponderado por pacientes-día.'
      );
      expect(summary.getCell('A25').value).toContain('Elegibilidad:');
      expect(summary.getCell('A26').value).toContain('No elegibles:');
      expect(day.getCell('B19').value).toBe(4);
      expect(day.getCell('B20').value).toBe(1);
      expect(day.getCell('B21').result).toBe(25);
      expect(summary.getCell('B20').result).toBe(expected.eligible);
      expect(summary.getCell('B21').result).toBe(expected.categorized);
      expect(summary.getCell('B22').result).toBe(40); // Not (100% + 25%) / 2.
      expect(summary.getCell('B20').formula).toContain("'02-10-2026'!B19");
      expect(summary.getCell('B11').result).toBe(1); // C2, intermedia.
      expect(summary.getCell('C11').result).toBe(1); // C2, media.
      expect(day.getCell('A24').value).toBe('Cama · Eloísa');
      expect(day.getCell('H30').value).toBe('No aplica');
      expect(day.getCell('I29').value).toBe('No elegible');
      expect(day.getCell('E29').value).toBeTruthy(); // Excluded result retained.
      for (const sheet of workbook.worksheets) {
        expect(sheet.getCell('B3').value).toBe('Cama intermedia');
        expect(sheet.getCell('C3').value).toBe('Cama media');
      }
      expect(day.getCell('B21').formula).toBe('IF(B19=0,"",ROUND(B20/B19*100,0))');
    });

    it('keeps unknown scores, author and time absent while retaining valid historical evidence', async () => {
      const data = sample();
      const row = data.rows[0];
      row.patientName = '=HYPERLINK("https://invalid.example")';
      row.rut = '0012345-K';
      row.evaluation = {
        ...row.evaluation!,
        author: '',
        recordedAt: '',
        dependencyScore: null,
        riskScore: null,
      };
      row.monthlyEvidence = {
        reportId: 'synthetic',
        state: 'found',
        sourceDate: '2026-10-02',
        checkedAt: data.generatedAt,
      };
      const { workbook } = await buildCudyrEssentialWorkbook(data);
      const reopened = new Workbook();
      await reopened.xlsx.load(await workbook.xlsx.writeBuffer());
      const day = reopened.getWorksheet('01-10-2026')!;
      expect(day.getCell('C25').value).toBe(row.patientName);
      expect(day.getCell('C25').formula).toBeUndefined();
      expect(day.getCell('D25').value).toBe('0012345-K');
      expect(day.getCell('E25').value).toBe(row.evaluation.category);
      expect(day.getCell('G25').value).toBe('No informado');
      expect(day.getRow(24).values).not.toEqual(
        expect.arrayContaining(['P. dependencia', 'P. riesgo', 'Origen CUDYR'])
      );
      expect(day.columnCount).toBe(10);
      expect(day.getCell('B20').value).toBe(1);
    });

    it('does not present missing census or zero eligible days as 0% compliance', async () => {
      const data = sample();
      data.coverage = data.coverage.filter(day => day.date !== '2026-10-03');
      const { workbook } = await buildCudyrEssentialWorkbook(data);
      expect(workbook.getWorksheet('03-10-2026')!.getCell('A2').value).toContain('Sin censo');
      expect(workbook.getWorksheet('03-10-2026')!.getCell('B19').value).toBeNull();
      expect(workbook.getWorksheet('04-10-2026')!.getCell('B21').result).not.toBe(0);
      expect(workbook.getWorksheet('Resumen CUDYR Mensual')!.getCell('A2').value).toContain(
        'por verificar'
      );
    });
  });
});
