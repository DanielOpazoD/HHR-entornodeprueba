import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';

import { BEDS } from '@/constants/beds';
import { applyCensusWorkbookMetadata } from '@/services/exporters/excel/builder';
import {
  buildCensusWorkbookSheetDescriptors,
  reserveUniqueCensusSheetName,
} from '@/services/exporters/excel/censusWorkbookSheetDescriptorController';
import {
  applyCensusDaySheetColumnLayout,
  createCensusWorkbookDaySheet,
} from '@/services/exporters/excel/censusWorkbookDaySheetBuilder';
import { __private__ as serializerPrivate } from '@/services/exporters/excel/censusWorkbookSerializer';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';
import type { UpcChecklistRecord } from '@/domain/upc/upcContracts';

const buildPatient = (bedId: string, patientName: string): PatientData => ({
  bedId,
  isBlocked: false,
  bedMode: 'Cama',
  hasCompanionCrib: false,
  patientName,
  rut: '11.111.111-1',
  age: '30',
  pathology: 'Patología de prueba',
  specialty: Specialty.MEDICINA,
  status: PatientStatus.ESTABLE,
  admissionDate: '2024-05-01',
  hasWristband: true,
  devices: [],
  surgicalComplication: false,
  isUPC: false,
});

const buildUpcChecklist = (
  classification: UpcChecklistRecord['classification']
): UpcChecklistRecord => ({
  classification,
  uciCriteria: classification === 'UPC_UCI' ? ['uci_vmi'] : [],
  utiCriteria: classification === 'UPC_UTI' ? ['uti_mon_cardiaca'] : [],
  evaluatedAt: '2026-04-18T12:00:00.000Z',
});

const buildRecord = (date: string, patientName: string): DailyRecord => ({
  date,
  beds: {
    [BEDS[0].id]: buildPatient(BEDS[0].id, patientName),
  },
  discharges: [],
  transfers: [],
  cma: [],
  lastUpdated: `${date}T00:00:00Z`,
  nurses: [],
  activeExtraBeds: [],
});

describe('census workbook controllers', () => {
  it('applies workbook metadata', () => {
    const workbook = new ExcelJS.Workbook();

    applyCensusWorkbookMetadata(workbook);

    expect(workbook.creator).toBe('Hospital Hanga Roa');
    expect(workbook.created).toBeInstanceOf(Date);
  });

  it('reserves unique sheet names with suffixes', () => {
    const usedNames = new Set<string>();

    expect(reserveUniqueCensusSheetName('03-05-2024', usedNames)).toBe('03-05-2024');
    expect(reserveUniqueCensusSheetName('03-05-2024', usedNames)).toBe('03-05-2024 (2)');
    expect(reserveUniqueCensusSheetName('A'.repeat(32), usedNames)).toBe('A'.repeat(31));
    expect(reserveUniqueCensusSheetName('a'.repeat(31), usedNames)).toBe('a'.repeat(27) + ' (2)');
    expect(reserveUniqueCensusSheetName('A'.repeat(31), usedNames)).toBe('A'.repeat(27) + ' (3)');
  });

  it('builds descriptors from explicit record lookup indexes', () => {
    const records = [
      buildRecord('2024-05-03', 'Paciente Corte'),
      buildRecord('2024-05-03', 'Paciente Actual'),
    ];

    const descriptors = buildCensusWorkbookSheetDescriptors(records, {
      sheetDescriptors: [
        { recordDate: '2024-05-03', recordLookupIndex: 1, sheetName: 'actual', sortOrder: 2 },
        { recordDate: '2024-05-03', recordLookupIndex: 0, sheetName: 'corte', sortOrder: 1 },
      ],
    });

    expect(descriptors.map(item => item.descriptor.sheetName)).toEqual(['corte', 'actual']);
    expect(descriptors[0]?.record.beds[BEDS[0].id]?.patientName).toBe('Paciente Corte');
  });

  it('applies day sheet column widths', () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('layout');
    sheet.columns = new Array(15).fill(null).map(() => ({ width: 1 }));

    applyCensusDaySheetColumnLayout(sheet);

    expect(sheet.columns[0]?.width).toBe(4);
    expect(sheet.columns[14]?.width).toBe(18);
  });

  it('creates a full day sheet with header and patient row', () => {
    const workbook = new ExcelJS.Workbook();
    createCensusWorkbookDaySheet(workbook, buildRecord('2024-05-01', 'Paciente Uno'), '01-05-2024');

    const sheet = workbook.getWorksheet('01-05-2024');
    expect(sheet?.getCell('A1').value).toBe('CENSO CAMAS DIARIO - HOSPITAL HANGA ROA');
    expect(sheet?.columns[0]?.width).toBe(4);
  });

  it('renders UPC as No in the visible sheet for non-eligible beds even with stale source data', () => {
    const workbook = new ExcelJS.Workbook();
    createCensusWorkbookDaySheet(
      workbook,
      {
        ...buildRecord('2024-05-01', ''),
        beds: {
          H1C1: {
            ...buildPatient('H1C1', 'Paciente Sala'),
            isUPC: true,
          },
        },
      } as DailyRecord,
      '01-05-2024'
    );

    const sheet = workbook.getWorksheet('01-05-2024');
    let patientRow = -1;

    sheet?.eachRow((row, rowNumber) => {
      if (row.getCell(4).value === 'Paciente Sala') {
        patientRow = rowNumber;
      }
    });

    expect(patientRow).toBeGreaterThan(0);
    expect(sheet?.getCell(`M${patientRow}`).value).toBe('No UPC');
  });

  it('renders detailed UPC classification in the visible sheet when checklist data exists', () => {
    const workbook = new ExcelJS.Workbook();
    createCensusWorkbookDaySheet(
      workbook,
      {
        ...buildRecord('2024-05-01', ''),
        beds: {
          [BEDS[0].id]: {
            ...buildPatient(BEDS[0].id, 'Paciente UTI'),
            isUPC: true,
            upcChecklist: buildUpcChecklist('UPC_UTI'),
          },
        },
      } as DailyRecord,
      '01-05-2024'
    );

    const sheet = workbook.getWorksheet('01-05-2024');
    let patientRow = -1;

    sheet?.eachRow((row, rowNumber) => {
      if (row.getCell(4).value === 'Paciente UTI') {
        patientRow = rowNumber;
      }
    });

    expect(patientRow).toBeGreaterThan(0);
    expect(sheet?.getCell(`M${patientRow}`).value).toBe('UPC-UTI');
  });

  it('renders legacy UPC checkbox records as UTI in the visible sheet', () => {
    const workbook = new ExcelJS.Workbook();
    createCensusWorkbookDaySheet(
      workbook,
      {
        ...buildRecord('2024-05-01', ''),
        beds: {
          [BEDS[0].id]: {
            ...buildPatient(BEDS[0].id, 'Paciente Legado'),
            isUPC: true,
          },
        },
      } as DailyRecord,
      '01-05-2024'
    );

    const sheet = workbook.getWorksheet('01-05-2024');
    let patientRow = -1;

    sheet?.eachRow((row, rowNumber) => {
      if (row.getCell(4).value === 'Paciente Legado') {
        patientRow = rowNumber;
      }
    });

    expect(patientRow).toBeGreaterThan(0);
    expect(sheet?.getCell(`M${patientRow}`).value).toBe('UPC-UTI');
  });
});

describe('censusWorkbookSerializer', () => {
  it('produces the expected legacy workbook password hash for HHR', () => {
    expect(serializerPrivate.hashLegacyWorkbookPassword('HHR')).toBe('CD68');
  });

  it('injects workbookProtection after workbookPr when it is missing', () => {
    const xml =
      '<workbook><workbookPr date1904="0"/><bookViews><workbookView activeTab="3" firstSheet="3"/></bookViews></workbook>';

    const protectedXml = serializerPrivate.injectWorkbookProtectionXml(xml, 'CC44');

    expect(protectedXml).toContain(
      '<workbookPr date1904="0"/><workbookProtection lockStructure="1" workbookPassword="CC44"/>'
    );
  });
});
