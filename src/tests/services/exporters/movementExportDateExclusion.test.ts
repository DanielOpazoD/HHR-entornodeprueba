import { describe, expect, it } from 'vitest';
import { BEDS } from '@/constants/beds';
import { buildCensusWorkbookPlan } from '@/services/exporters/censusExcelSheetPlan';
import { buildCensusMasterWorkbook } from '@/services/exporters/censusMasterWorkbook';
import { handoffMovements } from '@/domain/handoff/handoffReport';
import {
  buildLogicalSnapshotSheets,
  buildSummaryRows,
} from '@/services/exporters/excel/censusHiddenSheetsAggregation';
import {
  filterCmaForCensusExport,
  filterDischargesForCensusExport,
  filterTransfersForCensusExport,
  isCmaIncludedInCensusExportDay,
  isDischargeOrTransferIncludedInCensusExportDay,
  isWithinMovementDateCorrectionWindow,
  MOVEMENT_DATE_CORRECTION_WINDOW_DAYS,
} from '@/domain/movements/movementExportDatePolicy';
import {
  MOVEMENT_DATE_WINDOW_ERROR,
  resolveEditedMovementDateTimeValidationError,
} from '@/features/census/controllers/clinicalShiftCalendarController';
import { DataFactory } from '@/tests/factories/DataFactory';
import { clinicalWallClockToDate } from '@/utils/clinicalWallClock';
import type { DailyRecord } from '@/types/domain/dailyRecord';

const collectSheetTexts = (
  sheet: Awaited<ReturnType<typeof buildCensusMasterWorkbook>>['worksheets'][number]
): string[] => {
  const values: string[] = [];
  sheet.eachRow(row => {
    row.eachCell(cell => {
      if (cell.value !== null && cell.value !== undefined) {
        values.push(String(cell.value));
      }
    });
  });
  return values;
};

const buildDayRecord = (date: string): DailyRecord => ({
  date,
  beds: {},
  discharges: [
    DataFactory.createMockDischarge({
      id: 'dis-same-day',
      bedId: BEDS[0].id,
      bedName: BEDS[0].name,
      patientName: 'Alta Mismo Dia',
      movementDate: date,
      time: '14:00',
      status: 'Vivo',
      originalData: DataFactory.createMockPatient(BEDS[0].id, { patientName: 'Alta Mismo Dia' }),
    }),
    DataFactory.createMockDischarge({
      id: 'dis-prev-day',
      bedId: BEDS[1].id,
      bedName: BEDS[1].name,
      patientName: 'Alta Dia Anterior',
      movementDate: '2026-12-28',
      time: '14:30',
      status: 'Vivo',
      originalData: DataFactory.createMockPatient(BEDS[1].id, {
        patientName: 'Alta Dia Anterior',
      }),
    }),
    DataFactory.createMockDischarge({
      id: 'dis-next-day-daytime',
      bedId: BEDS[2].id,
      bedName: BEDS[2].name,
      patientName: 'Alta Dia Siguiente',
      movementDate: '2026-12-30',
      time: '15:00',
      status: 'Fallecido',
      originalData: DataFactory.createMockPatient(BEDS[2].id, {
        patientName: 'Alta Dia Siguiente',
      }),
    }),
  ],
  transfers: [
    DataFactory.createMockTransfer({
      id: 'tr-same-day',
      bedId: BEDS[3].id,
      bedName: BEDS[3].name,
      patientName: 'Traslado Mismo Dia',
      movementDate: date,
      time: '11:30',
      originalData: DataFactory.createMockPatient(BEDS[3].id, {
        patientName: 'Traslado Mismo Dia',
      }),
    }),
    DataFactory.createMockTransfer({
      id: 'tr-prev-day',
      bedId: BEDS[4].id,
      bedName: BEDS[4].name,
      patientName: 'Traslado Dia Anterior',
      movementDate: '2026-12-28',
      time: '15:30',
      originalData: DataFactory.createMockPatient(BEDS[4].id, {
        patientName: 'Traslado Dia Anterior',
      }),
    }),
    DataFactory.createMockTransfer({
      id: 'tr-next-day-daytime',
      bedId: BEDS[5].id,
      bedName: BEDS[5].name,
      patientName: 'Traslado Dia Siguiente',
      movementDate: '2026-12-30',
      time: '16:00',
      originalData: DataFactory.createMockPatient(BEDS[5].id, {
        patientName: 'Traslado Dia Siguiente',
      }),
    }),
  ],
  cma: [
    DataFactory.createMockCMA({
      id: 'cma-same-day',
      bedName: 'CMA-1',
      patientName: 'CMA Mismo Dia',
      movementDate: date,
      dischargeTime: '09:30',
    }),
    DataFactory.createMockCMA({
      id: 'cma-undated',
      bedName: 'CMA-2',
      patientName: 'CMA Sin Fecha',
      dischargeTime: '10:15',
    }),
    DataFactory.createMockCMA({
      id: 'cma-prev-day',
      bedName: 'CMA-3',
      patientName: 'CMA Dia Anterior',
      movementDate: '2026-12-28',
      dischargeTime: '08:44',
    }),
    DataFactory.createMockCMA({
      id: 'cma-next-day',
      bedName: 'CMA-4',
      patientName: 'CMA Dia Siguiente',
      movementDate: '2026-12-30',
      dischargeTime: '07:30',
    }),
  ],
  lastUpdated: '2026-12-29T18:00:00Z',
  nurses: ['Enfermera Demo'],
  activeExtraBeds: [],
});

describe('movementExportDatePolicy & Census Excel off-day exclusion', () => {
  it('excludes previous-day and next-day daytime movements while keeping same-day and overnight night-shift exits', () => {
    expect(
      isDischargeOrTransferIncludedInCensusExportDay(
        { movementDate: '2026-12-29', time: '14:00' },
        '2026-12-29'
      )
    ).toBe(true);
    expect(
      isDischargeOrTransferIncludedInCensusExportDay(
        { movementDate: '2026-12-28', time: '14:00' },
        '2026-12-29'
      )
    ).toBe(false);
    expect(
      isDischargeOrTransferIncludedInCensusExportDay(
        { movementDate: '2026-12-30', time: '15:00' },
        '2026-12-29'
      )
    ).toBe(false);
    expect(
      isDischargeOrTransferIncludedInCensusExportDay(
        { movementDate: '2026-12-30', time: '02:30' },
        '2026-12-29'
      )
    ).toBe(true);

    // CMA is strictly daytime: any date different from the census day is excluded, even early morning.
    expect(isCmaIncludedInCensusExportDay({ movementDate: '2026-12-29' }, '2026-12-29')).toBe(true);
    expect(isCmaIncludedInCensusExportDay({ movementDate: undefined }, '2026-12-29')).toBe(true);
    expect(isCmaIncludedInCensusExportDay({ movementDate: '2026-12-28' }, '2026-12-29')).toBe(
      false
    );
    expect(isCmaIncludedInCensusExportDay({ movementDate: '2026-12-30' }, '2026-12-29')).toBe(
      false
    );
  });

  it('excludes off-day discharges, transfers, and CMA from both workbook day sheets and hidden summary counts', async () => {
    const record = buildDayRecord('2026-12-29');

    expect(filterDischargesForCensusExport(record.discharges, record.date).map(d => d.id)).toEqual([
      'dis-same-day',
    ]);
    expect(filterTransfersForCensusExport(record.transfers, record.date).map(t => t.id)).toEqual([
      'tr-same-day',
    ]);
    expect(filterCmaForCensusExport(record.cma, record.date).map(c => c.id)).toEqual([
      'cma-same-day',
      'cma-undated',
    ]);

    const workbook = await buildCensusMasterWorkbook([record]);
    const daySheet = workbook.getWorksheet('29-12-2026');
    expect(daySheet).toBeDefined();

    const texts = collectSheetTexts(daySheet!);
    expect(texts).toContain('Alta Mismo Dia');
    expect(texts).toContain('Traslado Mismo Dia');
    expect(texts).toContain('CMA Mismo Dia');
    expect(texts).toContain('CMA Sin Fecha');

    expect(texts).not.toContain('Alta Dia Anterior');
    expect(texts).not.toContain('Alta Dia Siguiente');
    expect(texts).not.toContain('Traslado Dia Anterior');
    expect(texts).not.toContain('Traslado Dia Siguiente');
    expect(texts).not.toContain('CMA Dia Anterior');
    expect(texts).not.toContain('CMA Dia Siguiente');

    // Summary row values on the day sheet: E=Altas, F=Traslados, G=Hosp. Diurna, H=Fallecidos
    let summaryHeaderRow = -1;
    daySheet!.eachRow((row, rowNumber) => {
      if (row.getCell(5).value === 'Altas') {
        summaryHeaderRow = rowNumber;
      }
    });
    expect(summaryHeaderRow).toBeGreaterThan(0);
    expect(daySheet!.getRow(summaryHeaderRow).getCell(7).value).toBe('CMA');
    const valuesRow = daySheet!.getRow(summaryHeaderRow + 1);
    expect(valuesRow.getCell(5).value).toBe(1);
    expect(valuesRow.getCell(6).value).toBe(1);
    expect(valuesRow.getCell(7).value).toBe(2);
    expect(valuesRow.getCell(8).value).toBe(0);

    // Hidden monthly summary aggregation matches day sheet counts
    const [summaryRow] = buildSummaryRows(
      buildLogicalSnapshotSheets([
        {
          record,
          descriptor: {
            recordLookupIndex: 0,
            recordDate: record.date,
            sheetName: '29-12-2026',
          },
          resolvedSheetName: '29-12-2026',
        },
      ])
    );
    expect(summaryRow).toMatchObject({
      discharges: 1,
      transfers: 1,
      cma: 2,
      deceased: 0,
    });
  });

  it('does not resurrect off-day future movements into active beds during current-day cutoff snapshot', () => {
    const record = buildDayRecord('2026-12-29');
    const plan = buildCensusWorkbookPlan({
      monthRecords: [record],
      currentDateString: '2026-12-29',
      now: clinicalWallClockToDate('2026-12-29', '18:00'),
    });

    const descriptor = plan.sheetDescriptors[0];
    expect(descriptor).toBeDefined();
    const snapshot = plan.records[descriptor!.recordLookupIndex ?? 0];
    expect(snapshot.discharges.map(d => d.id)).toEqual(['dis-same-day']);
    expect(snapshot.transfers.map(t => t.id)).toEqual(['tr-same-day']);
    expect((snapshot.cma ?? []).map(c => c.id)).toEqual(['cma-same-day', 'cma-undated']);
    expect(snapshot.beds[BEDS[2].id]).toBeUndefined();
    expect(snapshot.beds[BEDS[5].id]).toBeUndefined();
  });

  it('aligns handoffMovements (day, night, and medical full-day) with off-day date exclusion while preserving overnight exits', () => {
    const record = buildDayRecord('2026-12-29');
    record.discharges.push(
      DataFactory.createMockDischarge({
        id: 'dis-overnight-d1',
        bedId: BEDS[6].id,
        bedName: BEDS[6].name,
        patientName: 'Alta Madrugada D+1',
        movementDate: '2026-12-30',
        time: '02:15',
        status: 'Vivo',
      })
    );

    const medical = handoffMovements(record);
    expect(medical.discharges.map(d => d.id)).toEqual(['dis-same-day', 'dis-overnight-d1']);
    expect(medical.transfers.map(t => t.id)).toEqual(['tr-same-day']);
    expect(medical.cma.map(c => c.id)).toEqual(['cma-same-day', 'cma-undated']);

    const dayShift = handoffMovements(record, 'day');
    expect(dayShift.discharges.map(d => d.id)).toEqual(['dis-same-day']);
    expect(dayShift.transfers.map(t => t.id)).toEqual(['tr-same-day']);
    expect(dayShift.cma.map(c => c.id)).toEqual(['cma-same-day', 'cma-undated']);

    const nightShift = handoffMovements(record, 'night');
    expect(nightShift.discharges.map(d => d.id)).toEqual(['dis-overnight-d1']);
    expect(nightShift.transfers).toEqual([]);
    expect(nightShift.cma).toEqual([]);
  });

  it('enforces the symmetric ±14-day correction window for manually edited movement dates', () => {
    expect(MOVEMENT_DATE_CORRECTION_WINDOW_DAYS).toBe(14);
    expect(isWithinMovementDateCorrectionWindow('2026-01-31', '2026-02-14')).toBe(true);
    expect(isWithinMovementDateCorrectionWindow('2026-01-31', '2026-01-17')).toBe(true);
    expect(isWithinMovementDateCorrectionWindow('2026-01-31', '2026-02-15')).toBe(false);
    expect(
      resolveEditedMovementDateTimeValidationError({
        recordDate: '2026-01-31',
        movementDate: '2026-02-02',
        movementTime: '11:00',
      })
    ).toBeUndefined();
    expect(
      resolveEditedMovementDateTimeValidationError({
        recordDate: '2026-01-31',
        movementDate: '2026-02-20',
        movementTime: '11:00',
      })
    ).toBe(MOVEMENT_DATE_WINDOW_ERROR);
  });
});
