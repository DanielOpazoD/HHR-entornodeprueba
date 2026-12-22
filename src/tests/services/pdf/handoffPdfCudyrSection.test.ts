import { resolveHandoffCudyrPrintDisplay } from '@/services/cudyr/handoffCudyrPrintSupport';
import { buildDailyCudyrSummary } from '@/services/cudyr/cudyrSummary';
import { resolveCudyrRecordCompletion } from '@/domain/cudyr/cudyrCompletion';
import { describe, it, expect, vi } from 'vitest';
import { addCudyrTable } from '@/services/pdf/handoffPdfCudyrSection';
import { HANDOFF_PDF_PAGE_LAYOUT } from '@/services/pdf/handoffPdfPageLayout';
import { DataFactory, asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import { createEmptyPatient } from '@/domain/patient/patientFactory';

const createDocMock = () =>
  ({
    addPage: vi.fn(),
    setFont: vi.fn(),
    setFontSize: vi.fn(),
    text: vi.fn(),
    setDrawColor: vi.fn(),
    setLineWidth: vi.fn(),
    line: vi.fn(),
    internal: { pageSize: { height: 297, width: 210 } },
    lastAutoTable: { finalY: 100 },
  }) as unknown as Parameters<typeof addCudyrTable>[0];

describe('handoffPdfCudyrSection', () => {
  it.each([
    ['same episode', {}, true],
    ['readmission', { clinicalEpisodeId: 'another' }, false],
    ['different document', { document: 'other' }, false],
    ['different patient', { patientName: 'Otra persona' }, false],
    ['different source date', { sourceDate: '2027-01-02' }, false],
    ['unconfirmed file', { reportId: '' }, false],
  ] as const)(
    'uses the same documentary evidence for summary, completion, print and PDF (%s)',
    (_case, patch, valid) => {
      const date = '2026-12-31';
      const patient = {
        ...createEmptyPatient('R1'),
        patientName: 'Paciente Sintético',
        rut: 'synthetic',
        clinicalEpisodeId: 'episode',
        admissionDate: '2026-12-30',
        admissionTime: '09:00',
        cudyr: undefined,
        evaluationScores: {
          cudyr: {
            category: 'C2',
            source: 'Eloísa · informe mensual',
            recordedDate: date,
            documentaryEvidence: {
              documentType: 'RUT' as const,
              document: 'synthetic',
              patientName: 'Paciente Sintético',
              clinicalEpisodeId: 'episode',
              reportId: 'confirmed',
              sourceRow: 2,
              sourceDate: '2027-01-01',
              ...patch,
            },
          },
        },
      };
      const record = DataFactory.createMockDailyRecord(date, { beds: { R1: patient } });
      const table = vi.fn();
      addCudyrTable(createDocMock(), record, 10, table as never);
      expect({
        summary: buildDailyCudyrSummary(record).categorizedCount,
        completion: resolveCudyrRecordCompletion(record).completedCount,
        print: resolveHandoffCudyrPrintDisplay(date, patient).categorization.finalCat,
        pdf: table.mock.calls[0][1].body[0][19],
      }).toEqual({
        summary: Number(valid),
        completion: Number(valid),
        print: valid ? 'C2' : '',
        pdf: valid ? 'C2' : '-',
      });
    }
  );

  it('conserva el resultado oficial excluido sin sumarlo ni exponer los puntajes manuales', () => {
    const date = '2026-04-12';
    const record = DataFactory.createMockDailyRecord(date, {
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          patientName: 'Ejemplo',
          admissionDate: date,
          admissionTime: '23:30',
          cudyr: DataFactory.createMockCudyr({ changeClothes: 3 }),
          evaluationScores: { cudyr: { category: 'C1', source: 'Eloísa', recordedDate: date } },
        }),
      },
    });
    const table = vi.fn();
    addCudyrTable(createDocMock(), record, 10, table as never);
    const row = table.mock.calls[0][1].body[0];
    expect(row[1]).toContain('Excluido CUDYR');
    expect(row.slice(3, 19)).toEqual(Array(16).fill('-'));
    expect(row[19]).toBe('C1');
    expect(buildDailyCudyrSummary(record).categorizedCount).toBe(0);
  });

  it('renders canonical night-shift nurses in the CUDYR header', () => {
    const doc = createDocMock();
    const autoTable = vi.fn();
    const record = DataFactory.createMockDailyRecord('2026-03-07', {
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '2026-03-07T10:00:00.000Z',
      nursesNightShift: ['Carla', 'Rosa'],
    });

    addCudyrTable(doc, record, 10, autoTable as never);

    expect(autoTable).toHaveBeenCalledWith(
      doc,
      expect.objectContaining({
        margin: HANDOFF_PDF_PAGE_LAYOUT.margin,
      })
    );
    expect(doc.text).toHaveBeenCalledWith(
      expect.stringContaining('Enfermeros/as (Noche): Carla, Rosa'),
      expect.any(Number),
      expect.any(Number)
    );
  });

  it('renders canonical vacancy labels when no night-shift nurses are assigned', () => {
    const doc = createDocMock();
    const autoTable = vi.fn();
    const record = DataFactory.createMockDailyRecord('2026-03-07', {
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '2026-03-07T10:00:00.000Z',
      nursesNightShift: ['', ''],
    });

    addCudyrTable(doc, record, 10, autoTable as never);

    expect(doc.text).toHaveBeenCalledWith(
      expect.stringContaining('Enfermeros/as (Noche): Vacante, Vacante'),
      expect.any(Number),
      expect.any(Number)
    );
  });

  it('normalizes legacy vacancy markers in the CUDYR header', () => {
    const doc = createDocMock();
    const autoTable = vi.fn();
    const record = DataFactory.createMockDailyRecord('2026-03-07', {
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '2026-03-07T10:00:00.000Z',
      nursesNightShift: [' Carla ', '--'],
    });

    addCudyrTable(doc, record, 10, autoTable as never);

    expect(doc.text).toHaveBeenCalledWith(
      expect.stringContaining('Enfermeros/as (Noche): Carla, Vacante'),
      expect.any(Number),
      expect.any(Number)
    );
  });

  it('renders the fixed night-shift application timestamp in the PDF header', () => {
    const doc = createDocMock();
    const autoTable = vi.fn();
    const record = DataFactory.createMockDailyRecord('2026-03-07', {
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '2026-03-07T10:00:00.000Z',
      cudyrUpdatedAt: '2026-03-07T21:45:00',
    });

    addCudyrTable(doc, record, 10, autoTable as never);

    expect(doc.text).toHaveBeenCalledWith(
      expect.stringContaining('Turno 07-03-2026.'),
      expect.any(Number),
      expect.any(Number)
    );
    expect(doc.text).toHaveBeenCalledWith(
      expect.stringContaining('Fecha y hora de corte de aplicación: 08-03-2026, 01:00'),
      expect.any(Number),
      expect.any(Number)
    );
  });

  it('keeps the same fixed application timestamp even if only cudyrLockedAt exists', () => {
    const doc = createDocMock();
    const autoTable = vi.fn();
    const record = DataFactory.createMockDailyRecord('2026-03-07', {
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '2026-03-07T10:00:00.000Z',
      cudyrLockedAt: '2026-03-07T18:20:00',
    });

    addCudyrTable(doc, record, 10, autoTable as never);

    expect(doc.text).toHaveBeenCalledWith(
      expect.stringContaining('Fecha y hora de corte de aplicación: 08-03-2026, 01:00'),
      expect.any(Number),
      expect.any(Number)
    );
  });

  it('renders the summary headline with categorizable beds, categorized beds and index', () => {
    const doc = createDocMock();
    const autoTable = vi.fn();
    const record = DataFactory.createMockDailyRecord('2026-04-12', {
      beds: {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente categorizado',
          rut: '1-9',
          admissionDate: '2026-04-11',
          admissionTime: '18:00',
          cudyr: {
            changeClothes: 1,
            mobilization: 1,
            feeding: 0,
            elimination: 0,
            psychosocial: 0,
            surveillance: 0,
            vitalSigns: 0,
            fluidBalance: 0,
            oxygenTherapy: 0,
            airway: 0,
            proInterventions: 0,
            skinCare: 0,
            pharmacology: 0,
            invasiveElements: 0,
          },
        },
        R2: {
          ...createEmptyPatient('R2'),
          patientName: 'Paciente sin categorizar',
          rut: '2-7',
          admissionDate: '2026-04-11',
          admissionTime: '19:00',
          cudyr: undefined,
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '2026-04-12T10:00:00.000Z',
    });

    addCudyrTable(doc, record, 10, autoTable as never);

    expect(doc.text).toHaveBeenCalledWith(
      expect.stringContaining(
        'Camas categorizables = 2  |  Camas categorizadas = 1  |  Indice categorización = 50%'
      ),
      expect.any(Number),
      expect.any(Number)
    );
  });

  it('does not categorize blocked night-shift admissions and still keeps them visible in the table', () => {
    const doc = createDocMock();
    const autoTable = vi.fn();
    const record = DataFactory.createMockDailyRecord('2026-04-12', {
      beds: {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente bloqueado',
          rut: '1-9',
          admissionDate: '2026-04-12',
          admissionTime: '23:30',
          cudyr: {
            changeClothes: 3,
            mobilization: 3,
            feeding: 3,
            elimination: 3,
            psychosocial: 3,
            surveillance: 3,
            vitalSigns: 3,
            fluidBalance: 3,
            oxygenTherapy: 3,
            airway: 3,
            proInterventions: 3,
            skinCare: 3,
            pharmacology: 3,
            invasiveElements: 3,
          },
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '2026-04-12T10:00:00.000Z',
    });

    addCudyrTable(doc, record, 10, autoTable as never);

    const tableConfig = vi.mocked(autoTable).mock.calls[0]?.[1];
    expect(doc.text).not.toHaveBeenCalledWith(
      expect.stringContaining('A1: 1'),
      expect.any(Number),
      expect.any(Number)
    );
    expect(tableConfig?.body[0]?.[1]).toContain('(Excluido CUDYR)');
    expect(tableConfig?.body[0]?.[17]).toBe('-');
    expect(tableConfig?.body[0]?.[19]).toBe('-');
  });

  it('keeps clinical crib rows visible as excluded from CUDYR categorization in the PDF table', () => {
    const doc = createDocMock();
    const autoTable = vi.fn();
    const record = asStoredDailyRecordShape({
      date: '2026-04-12',
      beds: {
        R1: {
          patientName: 'Madre',
          rut: '1-9',
          admissionDate: '2026-04-11',
          admissionTime: '18:00',
          cudyr: {
            changeClothes: 1,
            mobilization: 0,
            feeding: 0,
            elimination: 0,
            psychosocial: 0,
            surveillance: 0,
            vitalSigns: 0,
            fluidBalance: 0,
            oxygenTherapy: 0,
            airway: 0,
            proInterventions: 0,
            skinCare: 0,
            pharmacology: 0,
            invasiveElements: 0,
          },
          clinicalCrib: {
            patientName: 'RN',
            rut: 'RN-1',
            admissionDate: '2026-04-11',
            admissionTime: '19:00',
            cudyr: {
              changeClothes: 0,
              mobilization: 0,
              feeding: 0,
              elimination: 0,
              psychosocial: 0,
              surveillance: 0,
              vitalSigns: 2,
              fluidBalance: 0,
              oxygenTherapy: 0,
              airway: 0,
              proInterventions: 0,
              skinCare: 0,
              pharmacology: 0,
              invasiveElements: 0,
            },
          },
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '2026-04-12T10:00:00.000Z',
    });

    addCudyrTable(doc, record, 10, autoTable as never);

    const tableConfig = vi.mocked(autoTable).mock.calls[0]?.[1];
    expect(doc.text).toHaveBeenCalledWith(
      expect.stringContaining(
        'Camas categorizables = 1  |  Camas categorizadas = 1  |  Indice categorización = 100%'
      ),
      expect.any(Number),
      expect.any(Number)
    );
    expect(tableConfig?.body).toHaveLength(2);
    expect(tableConfig?.body[1]?.[0]).toBe('R1 (CC)');
    expect(tableConfig?.body[1]?.[1]).toBe('RN (Excluido CUDYR)');
    expect(tableConfig?.body[1]?.[17]).toBe('-');
    expect(tableConfig?.body[1]?.[19]).toBe('-');
  });

  it('includes active extra beds in the PDF table body while keeping them excluded from CUDYR counts', () => {
    const doc = createDocMock();
    const autoTable = vi.fn();
    const record = DataFactory.createMockDailyRecord('2026-04-12', {
      activeExtraBeds: ['BOX1'],
      beds: {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente Regular',
          rut: '1-9',
          admissionDate: '2026-04-11',
          admissionTime: '10:00',
          evaluationScores: {
            cudyr: {
              category: 'C1',
              recordedDate: '2026-04-12',
              source: 'Eloísa · Gestión de Camas',
            },
          },
        },
        BOX1: {
          ...createEmptyPatient('BOX1'),
          patientName: 'Paciente Extra',
          rut: '9-9',
          admissionDate: '2026-04-11',
          admissionTime: '10:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '2026-04-12T10:00:00.000Z',
    });

    addCudyrTable(doc, record, 10, autoTable as never);

    const tableConfig = vi.mocked(autoTable).mock.calls[0]?.[1];
    expect(doc.text).toHaveBeenCalledWith(
      expect.stringContaining(
        'Camas categorizables = 1  |  Camas categorizadas = 1  |  Indice categorización = 100%'
      ),
      expect.any(Number),
      expect.any(Number)
    );
    expect(tableConfig?.body).toHaveLength(2);
    expect(tableConfig?.body[0]?.[0]).toBe('R1');
    expect(tableConfig?.body[0]?.[19]).toBe('C1');
    expect(tableConfig?.body[1]?.[0]).toBe('B1UEA');
    expect(tableConfig?.body[1]?.[1]).toBe('Paciente E. (Excluido CUDYR)');
    expect(tableConfig?.body[1]?.[19]).toBe('-');
  });
});
