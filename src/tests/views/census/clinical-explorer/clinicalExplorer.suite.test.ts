import '../../../features/laboratory/labAnalyticsController.testSupport';
import {
  buildDetail,
  buildExam,
  buildFinding,
} from '../../../features/laboratory/labAnalyticsController.testSupport';
import { buildTestCensusRows } from '../censusBedRows.testSupport';
import {
  DownloadAssemblyError,
  mergePdfDocuments,
  printable,
  readHistoryArchive,
  renderCtReportTextPdf,
  renderLabResultsPdf,
  zipDocuments,
} from '@/features/census/components/clinical-explorer/clinicalExplorerDownloadBundle';
import { isVersionAtLeast } from '@/features/census/components/clinical-explorer/clinicalExplorerDownloadModel';
import type { DownloadDocument } from '@/features/census/components/clinical-explorer/clinicalExplorerDownloadModel';
import {
  countPendingInRange,
  parseHistorySummary,
  splitCtStudiesByDay,
} from '@/features/census/components/clinical-explorer/clinicalExplorerDownloadScope';
import { buildLabReportGroups } from '@/features/census/components/clinical-explorer/clinicalExplorerLabDownloadModel';
import {
  buildLabSeriesModel,
  buildNiceTicks,
  calendarDaysBetween,
  parseColumnKey,
  selectDefaultLabVariables,
} from '@/features/census/components/clinical-explorer/clinicalExplorerLabModel';
import {
  canExploreClinicalPatient,
  clinicalExplorerPatientIdentity,
  filterClinicalExplorerPatients,
  listClinicalExplorerExamCandidates,
  listClinicalExplorerPatients,
  resolveClinicalExplorerNeighbour,
} from '@/features/census/controllers/clinicalExplorerController';
import { buildAnalysisData } from '@/features/laboratory';
import type { MMRADExam } from '@/features/radiology/services/mmradService';
import { DataFactory } from '@/tests/factories/DataFactory';
import { PDFDocument } from 'pdf-lib';
import PizZip from 'pizzip';
import { describe, expect, it } from 'vitest';

describe('clinicalExplorerController', () => {
  const patient = (bedId: string, overrides = {}) =>
    DataFactory.createMockPatient(bedId, {
      patientName: `Paciente ${bedId}`,
      rut: '12.345.678-5',
      clinicalEpisodeId: `ep-${bedId}`,
      ...overrides,
    });

  describe('clinicalExplorerController', () => {
    it('lists the census patients in bed order and leaves out those without RUT or episode', () => {
      const beds = {
        H1C1: patient('H1C1'),
        R1: patient('R1'),
        R2: patient('R2', { documentType: 'Pasaporte' }),
        R3: patient('R3', { clinicalEpisodeId: '' }),
        R4: patient('R4', { rut: '12.345.678-9' }),
        H2C1: patient('H2C1', {
          clinicalCrib: patient('H2C1', {
            patientName: 'RN sintético',
            clinicalEpisodeId: 'ep-rn',
          }),
        }),
      };
      const listed = listClinicalExplorerPatients(buildTestCensusRows(beds));
      expect(listed.map(entry => entry.bedId)).toEqual(['R1', 'H1C1', 'H2C1']);
      expect(listed[0].episodeId).toBe('ep-R1');
    });

    it('names request candidates by patient and episode, once each, in census order', () => {
      const listed = listClinicalExplorerPatients(
        buildTestCensusRows({
          R1: patient('R1', { clinicalEpisodeId: 'ep-same', patientName: 'Primera fila' }),
          R2: patient('R2', { clinicalEpisodeId: 'ep-same', patientName: 'Fila repetida' }),
          R3: patient('R3', { rut: '1.000.105-6' }),
        })
      );
      expect(clinicalExplorerPatientIdentity(listed[0])).toBe('123456785:ep-same');
      // The same patient and episode in two beds is one person: the first bed stands for it.
      expect(
        listClinicalExplorerExamCandidates(listed).map(candidate => [
          candidate.key,
          candidate.label,
          candidate.data.patientName,
        ])
      ).toEqual([
        ['123456785:ep-same', 'R1', 'Primera fila'],
        ['10001056:ep-R3', 'R3', 'Paciente R3'],
      ]);
    });

    it('treats a blocked bed and a passport holder as not explorable', () => {
      expect(canExploreClinicalPatient(patient('R1', { documentType: 'Pasaporte' }))).toBe(false);
      expect(canExploreClinicalPatient(patient('R1', { rut: '-' }))).toBe(false);
      expect(canExploreClinicalPatient(patient('R1'))).toBe(true);
    });

    it('filters by name without accents, by RUT and by bed', () => {
      const patients = listClinicalExplorerPatients(
        buildTestCensusRows({
          R1: patient('R1', { patientName: 'MOPÉF SINTÉTICA' }),
          H1C1: patient('H1C1', { patientName: 'PEDRO SINTÉTICO', rut: '1.000.105-6' }),
        })
      );
      expect(filterClinicalExplorerPatients(patients, 'mopef').map(p => p.bedId)).toEqual(['R1']);
      expect(filterClinicalExplorerPatients(patients, '1.000').map(p => p.bedId)).toEqual(['H1C1']);
      expect(filterClinicalExplorerPatients(patients, 'h1c1').map(p => p.bedId)).toEqual(['H1C1']);
      expect(filterClinicalExplorerPatients(patients, '  ')).toHaveLength(2);
    });

    it('moves to the neighbouring bed and stops at both ends', () => {
      const patients = listClinicalExplorerPatients(
        buildTestCensusRows({ R1: patient('R1'), R2: patient('R2'), H1C1: patient('H1C1') })
      );
      expect(resolveClinicalExplorerNeighbour(patients, 'R2', -1)).toBe('R1');
      expect(resolveClinicalExplorerNeighbour(patients, 'R2', 1)).toBe('H1C1');
      expect(resolveClinicalExplorerNeighbour(patients, 'R1', -1)).toBeNull();
      expect(resolveClinicalExplorerNeighbour(patients, 'H1C1', 1)).toBeNull();
      expect(resolveClinicalExplorerNeighbour(patients, 'NEO 1', 1)).toBeNull();
    });
  });
});

describe('clinicalExplorerDownloadBundle', () => {
  /** A synthetic PDF whose pages have a known width, so the order of a join can be read back. */
  const syntheticPdf = async (width: number, pages = 1): Promise<Uint8Array> => {
    const doc = await PDFDocument.create();
    for (let page = 0; page < pages; page += 1) doc.addPage([width, 400]);
    return doc.save();
  };

  const widths = async (bytes: Uint8Array): Promise<number[]> =>
    (await PDFDocument.load(bytes)).getPages().map(page => Math.round(page.getWidth()));

  const heading = {
    patientName: 'PACIENTE SINTÉTICO',
    rut: '12.345.678-5',
    generatedAt: '06-11-2026 14:30',
  };

  describe('explorer download assembly', () => {
    it('reads the history PDFs and the stays the extension summary lists', async () => {
      const zip = new PizZip();
      zip.file(
        '00 Resumen.csv',
        '\uFEFFRUT;Nombre;Ingreso;Egreso;Documento;Resultado;Archivo\r\n' +
          '12345678-5;PACIENTE;2026-11-03;En curso;Historial de hospitalización;Descargado;PACIENTE - 12345678-5 - Historial hospitalizacion - ingreso 2026-11-03.pdf\r\n' +
          '12345678-5;PACIENTE;2026-10-01;2026-11-03;Historial de hospitalización;Descargado;PACIENTE - 12345678-5 - Historial hospitalizacion - ingreso 2026-10-01.pdf\r\n'
      );
      zip.file(
        'PACIENTE - 12345678-5 - Historial hospitalizacion - ingreso 2026-11-03.pdf',
        await syntheticPdf(200),
        { binary: true }
      );
      zip.file(
        'PACIENTE - 12345678-5 - Historial hospitalizacion - ingreso 2026-10-01.pdf',
        await syntheticPdf(210),
        { binary: true }
      );
      const archive = new Blob([zip.generate({ type: 'uint8array' })], { type: 'application/zip' });

      const history = await readHistoryArchive(archive);

      expect(history.files.map(file => file.name)).toEqual([
        'PACIENTE - 12345678-5 - Historial hospitalizacion - ingreso 2026-10-01.pdf',
        'PACIENTE - 12345678-5 - Historial hospitalizacion - ingreso 2026-11-03.pdf',
      ]);
      expect(await widths(history.files[0]!.bytes)).toEqual([210]);
      expect(history.stays?.map(stay => stay.startDate)).toEqual(['2026-11-03', '2026-10-01']);
    });

    it('reports no verifiable stays when the summary is missing', async () => {
      const zip = new PizZip();
      zip.file('a.pdf', await syntheticPdf(200), { binary: true });
      const history = await readHistoryArchive(
        new Blob([zip.generate({ type: 'uint8array' })], { type: 'application/zip' })
      );
      expect(history.stays).toBeNull();
    });

    it('joins every page of every document in the order given', async () => {
      const documents: DownloadDocument[] = [
        { part: 'record', fileName: 'ficha.pdf', bytes: await syntheticPdf(100, 2) },
        { part: 'lab', fileName: 'lab.pdf', bytes: await syntheticPdf(200) },
        { part: 'ct', fileName: 'tac.pdf', bytes: await syntheticPdf(300) },
      ];
      expect(await widths(await mergePdfDocuments(documents))).toEqual([100, 100, 200, 300]);
    });

    it('names the document it cannot read instead of joining without it', async () => {
      const documents: DownloadDocument[] = [
        { part: 'record', fileName: 'ficha.pdf', bytes: await syntheticPdf(100) },
        { part: 'ct', fileName: 'tac roto.pdf', bytes: new TextEncoder().encode('not a pdf') },
      ];
      const join = mergePdfDocuments(documents);
      await expect(join).rejects.toBeInstanceOf(DownloadAssemblyError);
      await expect(join).rejects.toThrow('No se pudo leer «tac roto.pdf» para unirlo.');
    });

    it('packs each document as its own file, numbered by part, with its bytes intact', async () => {
      const ficha = await syntheticPdf(100);
      const zip = new PizZip(
        zipDocuments([
          { part: 'record', fileName: 'ficha.pdf', bytes: ficha },
          { part: 'lab', fileName: 'lab.pdf', bytes: await syntheticPdf(200) },
          { part: 'ct', fileName: 'tac.pdf', bytes: await syntheticPdf(300) },
        ])
      );
      expect(Object.keys(zip.files)).toEqual(['1 ficha.pdf', '2 lab.pdf', '3 tac.pdf']);
      expect(zip.file('1 ficha.pdf')?.asUint8Array()).toEqual(ficha);
    });

    it('spells clinical symbols Helvetica cannot print instead of dropping them', () => {
      expect(printable('Nódulo de 5–10 mm; TFG ≥ 60 mL/min; “sin cambios”')).toBe(
        'Nódulo de 5-10 mm; TFG >= 60 mL/min; "sin cambios"'
      );
      expect(printable('10⁹/L μmol/L')).toBe('10^9/L µmol/L');
      // Anything else outside Latin-1 stays visible as a mark, never vanishes.
      expect(printable('a😀b')).toBe('a?b');
    });

    it('writes the Syslab results and a CT report text as readable PDFs', async () => {
      const rows = Array.from({ length: 120 }, (_, index) => ({
        columnKey: '02/11/2026 08:30',
        name: `Analito sintético ${index}`,
        time: '08:30',
        display: String(index),
        unit: 'μmol/L',
        refValue: '1 - 2',
      }));
      const lab = await renderLabResultsPdf({
        ...heading,
        range: { from: '2026-11-01', to: '2026-11-06' },
        groups: [{ columnKey: '02/11/2026 08:30', dayIso: '2026-11-02', time: '08:30', rows }],
      });
      // 120 results do not fit on one A4 page: the table continues instead of being cut.
      expect((await PDFDocument.load(lab)).getPageCount()).toBeGreaterThan(1);

      const ct = await renderCtReportTextPdf({
        ...heading,
        exam: {
          nombre_examen: 'TC tórax',
          fecha_examen: '03/11/2026 10:15',
          fecha_asignacion: '03/11/2026',
          mod: 'CT',
          estado: 'Validado',
          pdf_url: null,
          dicom_url: null,
          informe_html_url: null,
          report: {
            title: 'TC de tórax',
            technique: 'Técnica sintética.',
            antecedentesClinicos: null,
            findings: 'Hallazgo sintético.',
            impression: 'Impresión sintética.',
          },
        },
      });
      expect((await PDFDocument.load(ct)).getPageCount()).toBe(1);
    });
  });
});

describe('clinicalExplorerDownloadScope', () => {
  const exam = (overrides: Partial<MMRADExam>): MMRADExam => ({
    nombre_examen: 'TC tórax',
    fecha_examen: '01/11/2026 09:00',
    fecha_asignacion: '01/11/2026',
    mod: 'CT',
    estado: 'Validado',
    pdf_url: null,
    dicom_url: null,
    informe_html_url: null,
    report: null,
    ...overrides,
  });

  describe('extension version and ZIP summary', () => {
    it('compares versions numerically and rejects unreadable ones', () => {
      expect(isVersionAtLeast('0.48.74', '0.48.71')).toBe(true);
      expect(isVersionAtLeast('0.48.71', '0.48.71')).toBe(true);
      expect(isVersionAtLeast('0.48.9', '0.48.71')).toBe(false);
      expect(isVersionAtLeast('0.49', '0.48.71')).toBe(true);
      expect(isVersionAtLeast('dev', '0.48.71')).toBe(false);
    });

    it('reads each listed stay and its file from the extension summary, quotes included', () => {
      const csv =
        '\uFEFFRUT;Nombre;Ingreso;Egreso;Documento;Resultado;Archivo\r\n' +
        '12.345.678-5;"PÉREZ; ANA";2026-11-01;En curso;Historial de hospitalización;Descargado;"a.pdf"\r\n' +
        '12.345.678-5;PÉREZ;2026-11-01;2026-11-01;Historial de hospitalización;No descargado: HTTP 500;\r\n' +
        '12.345.678-5;;;;;Sin hospitalizaciones en el periodo;\r\n';
      expect(parseHistorySummary(csv)).toEqual([
        { startDate: '2026-11-01', fileName: 'a.pdf' },
        { startDate: '2026-11-01', fileName: '' },
      ]);
      expect(parseHistorySummary('RUT;Nombre\r\n')).toBeNull();
    });

    it('keeps a stay whose quoted name spans lines, so a duplicate admission is never hidden', () => {
      const csv =
        '\uFEFFRUT;Nombre;Ingreso;Egreso;Documento;Resultado;Archivo\r\n' +
        '12.345.678-5;"Paciente\nSintetico";2026-11-01;2026-11-01;Historial de hospitalización;No descargado: HTTP 500;\r\n' +
        '12.345.678-5;PACIENTE;2026-11-01;En curso;Historial de hospitalización;Descargado;b.pdf\r\n';
      expect(parseHistorySummary(csv)).toEqual([
        { startDate: '2026-11-01', fileName: '' },
        { startDate: '2026-11-01', fileName: 'b.pdf' },
      ]);
      // A cell left open, or a document row without a readable «Ingreso», cannot be trusted.
      expect(parseHistorySummary(csv.replace('"Paciente', 'Paciente'))).toBeNull();
      expect(
        parseHistorySummary(
          'RUT;Nombre;Ingreso;Egreso;Documento;Resultado;Archivo\r\n1;A;;;Historial de hospitalización;Descargado;a.pdf\r\n'
        )
      ).toBeNull();
    });

    it('sets apart CT studies after a past census day and counts pending reports by range', () => {
      const before = exam({ nombre_examen: 'TC tórax', fecha_examen: '01/11/2026 09:00' });
      const after = exam({ nombre_examen: 'TC abdomen', fecha_examen: '05/11/2026 10:00' });
      expect(splitCtStudiesByDay([before, after], '2026-11-01')).toEqual({
        kept: [before],
        later: [after],
      });
      expect(splitCtStudiesByDay([before, after], null)).toEqual({
        kept: [before, after],
        later: [],
      });
      const range = { from: '2026-11-02', to: '2026-11-04' };
      expect(countPendingInRange(['2026-11-01', '2026-11-03', '', '2026-11-05'], range)).toBe(2);
    });
  });
});

describe('clinicalExplorerLabModel', () => {
  const exams = [
    buildExam({
      id: '1',
      link: 'hhr-syslab-extension://batch/a/exam/1',
      date: '28/10/2026',
      time: '19:20:00',
      exams: ['HEMOGRAMA', 'PCR'],
    }),
    buildExam({
      id: '2',
      link: 'hhr-syslab-extension://batch/a/exam/2',
      date: '30/10/2026',
      time: '07:40:00',
      exams: ['PERFIL BIOQUIMICO'],
    }),
    buildExam({
      id: '3',
      link: 'hhr-syslab-extension://batch/a/exam/3',
      date: '03/11/2026',
      time: '07:40:00',
      exams: ['PERFIL BIOQUIMICO'],
    }),
  ];
  const details = [
    buildDetail({
      url: exams[0].link!,
      findings: [
        buildFinding({
          section: 'HEMOGRAMA',
          analysis: 'Hemoglobina',
          result: '12,8',
          unit: 'g/dL',
          refValue: '12,0 - 16,0',
        }),
        buildFinding({
          section: 'BIOQUIMICA',
          analysis: 'Proteina C Reactiva',
          result: '186',
          unit: 'mg/L',
          refValue: '0 - 5',
        }),
        buildFinding({
          section: 'BIOQUIMICA',
          analysis: 'Creatinina',
          result: '1,1',
          unit: 'mg/dL',
          refValue: '0,7 - 1,2',
        }),
      ],
    }),
    buildDetail({
      url: exams[1].link!,
      findings: [
        buildFinding({
          section: 'BIOQUIMICA',
          analysis: 'Creatinina',
          result: '1,9',
          unit: 'mg/dL',
          refValue: '0,7 - 1,2',
        }),
        buildFinding({
          section: 'BIOQUIMICA',
          analysis: 'Proteina C Reactiva',
          result: '<5',
          unit: 'mg/L',
          refValue: '0 - 5',
        }),
        buildFinding({
          section: 'BIOQUIMICA',
          analysis: 'Sodio',
          result: '136',
          unit: 'mmol/L',
          refValue: '135 - 145',
        }),
      ],
    }),
    buildDetail({
      url: exams[2].link!,
      findings: [
        buildFinding({
          section: 'BIOQUIMICA',
          analysis: 'Creatinina',
          result: '1,3',
          unit: 'mg/dL',
          refValue: '0,7 - 1,2',
        }),
        buildFinding({
          section: 'ORINA',
          analysis: 'Aspecto',
          result: 'Claro',
          unit: '',
          refValue: '',
          qualitative: true,
        }),
      ],
    }),
  ];

  describe('clinicalExplorerLabModel', () => {
    const analysis = buildAnalysisData(details, exams);
    const model = buildLabSeriesModel(analysis, exams);

    it('builds one numeric series per variable, in clinical order, skipping bounded values', () => {
      expect(model.variables.map(v => v.name)).toEqual([
        'Creatinina',
        'Proteina C Reactiva',
        'Hemoglobina',
        'Sodio',
      ]);
      const creatinine = model.variables[0];
      expect(creatinine.unit).toBe('mg/dL');
      expect(creatinine.points.map(p => [p.dayIso, p.time, p.value, p.display])).toEqual([
        ['2026-10-28', '19:20', 1.1, '1,1'],
        ['2026-10-30', '07:40', 1.9, '1,9'],
        ['2026-11-03', '07:40', 1.3, '1,3'],
      ]);
      // "<5" has no place on a scale; it stays in the day table.
      expect(model.variables[1].points).toHaveLength(1);
      expect(model.days).toEqual(['2026-10-28', '2026-10-30', '2026-11-03']);
    });

    it('defaults to creatinine, CRP and haemoglobin when present, else the first trends', () => {
      expect(selectDefaultLabVariables(model.variables, 4)).toEqual([
        'Creatinina|mg/dl',
        'Proteina C Reactiva|mg/l',
        'Hemoglobina|g/dl',
      ]);
      expect(selectDefaultLabVariables(model.variables.slice(3), 4)).toEqual(['Sodio|mmol/l']);
    });

    it('lists every result of one day, numeric or not, with time and reference text', () => {
      expect(
        buildLabReportGroups(analysis, { from: '2026-10-30', to: '2026-10-30' })[0]!.rows.map(r => [
          r.name,
          r.display,
          r.unit,
          r.refValue,
        ])
      ).toEqual([
        ['Creatinina', '1,9', 'mg/dL', '0,7 - 1,2'],
        ['Proteina C Reactiva', '<5', 'mg/L', '0 - 5'],
        ['Sodio', '136', 'mmol/L', '135 - 145'],
      ]);
      expect(buildLabReportGroups(analysis, { from: '2026-11-01', to: '2026-11-01' })).toEqual([]);
    });

    it('keeps the raw unit on the scale and splits an analysis reported in two units', () => {
      const twoUnits = [
        buildExam({
          id: '7',
          link: 'hhr-syslab-extension://batch/b/exam/7',
          date: '01/11/2026',
          time: '08:30:00',
          exams: ['HEMOGRAMA'],
        }),
        buildExam({
          id: '8',
          link: 'hhr-syslab-extension://batch/b/exam/8',
          date: '01/11/2026',
          time: '08:30:59',
          exams: ['PERFIL'],
        }),
        buildExam({
          id: '9',
          link: 'hhr-syslab-extension://batch/b/exam/9',
          date: '02/11/2026',
          time: '07:00:00',
          exams: ['PERFIL'],
        }),
      ];
      const result = buildAnalysisData(
        [
          buildDetail({
            url: twoUnits[0]!.link!,
            findings: [
              buildFinding({
                section: 'HEMOGRAMA',
                analysis: 'Recuento Leucocitos',
                result: '7,280',
                unit: 'x10^3/ul',
                refValue: '4,0 - 10,0',
              }),
            ],
          }),
          buildDetail({
            url: twoUnits[1]!.link!,
            findings: [
              buildFinding({
                section: 'BIOQUIMICA',
                analysis: 'Creatinina',
                result: '1,0',
                unit: 'mg/dL',
                refValue: '0,7 - 1,2',
              }),
            ],
          }),
          buildDetail({
            url: twoUnits[2]!.link!,
            findings: [
              buildFinding({
                section: 'BIOQUIMICA',
                analysis: 'Creatinina',
                result: '88',
                unit: 'µmol/L',
                refValue: '62 - 106',
              }),
            ],
          }),
        ],
        twoUnits
      );
      const series = buildLabSeriesModel(result, twoUnits);
      expect(series.variables.map(v => [v.name, v.unit, v.points.map(p => p.value)])).toEqual([
        ['Creatinina · mg/dL', 'mg/dL', [1]],
        ['Creatinina · µmol/L', 'µmol/L', [88]],
        ['Recuento Leucocitos', 'x10^3/ul', [7.28]],
      ]);
      expect(series.variables[2]!.points[0]!.display).toBe('7,280');
      // Two orders in the same minute keep their own column.
      const rows = buildLabReportGroups(result, { from: '2026-11-01', to: '2026-11-01' }).flatMap(
        group => group.rows
      );
      expect(rows.map(r => r.columnKey)).toEqual([
        '01/11/2026 08:30:00 (#7)',
        '01/11/2026 08:30:59 (#8)',
      ]);
      expect(rows.map(r => r.time)).toEqual(['08:30:00', '08:30:59']);
      expect(selectDefaultLabVariables(series.variables, 4)).toEqual([
        'Creatinina|mg/dl',
        'Creatinina|umol/l',
      ]);
      expect(series.variables.map(v => v.id)).toEqual([
        'Creatinina|mg/dl',
        'Creatinina|umol/l',
        'Recuento Leucocitos|x10^3/ul',
      ]);
    });

    it('reads column keys with and without time and counts calendar days without a device clock', () => {
      expect(parseColumnKey('30/10/2026 07:40')).toEqual({ dayIso: '2026-10-30', time: '07:40' });
      expect(parseColumnKey('30/10/2026 07:40:59 (#2)')).toEqual({
        dayIso: '2026-10-30',
        time: '07:40:59',
      });
      expect(parseColumnKey('30/10/2026 (#44)')).toEqual({ dayIso: '2026-10-30', time: '' });
      expect(parseColumnKey('Desconocido')).toBeNull();
      expect(calendarDaysBetween('2026-10-28', '2026-11-04')).toBe(7);
      expect(buildNiceTicks(1.1, 1.9)).toEqual({ min: 1, max: 2, ticks: [1, 1.5, 2] });
      expect(buildNiceTicks(38, 210).ticks).toEqual([0, 100, 200, 300]);
    });
  });
});
