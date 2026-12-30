import type { Workbook, Worksheet } from 'exceljs';

import type { CensusExportRecord } from '@/shared/contracts/censusExportRecord';
import { calculateStats } from '@/services/calculations/statsCalculator';
import { addHeaderSection } from '@/services/exporters/excel/sections/headerSection';
import { addSummarySection } from '@/services/exporters/excel/sections/summarySection';
import { addCensusTable } from '@/services/exporters/excel/sections/censusTable';
import {
  addMovementTable,
  CMA_TABLE,
  DISCHARGES_TABLE,
  TRANSFERS_TABLE,
} from '@/services/exporters/excel/sections/movementTables';
import {
  filterCmaForCensusExport,
  filterDischargesForCensusExport,
  filterTransfersForCensusExport,
} from '@/domain/movements/movementExportDatePolicy';

const CENSUS_DAY_SHEET_WIDTHS = [4, 10, 9, 24, 16, 8, 28, 16, 12, 12, 7, 7, 7, 7, 18];

export const applyCensusDaySheetColumnLayout = (worksheet: Worksheet): void => {
  CENSUS_DAY_SHEET_WIDTHS.forEach((width, idx) => {
    worksheet.getColumn(idx + 1).width = width;
  });
};

export const createCensusWorkbookDaySheet = (
  workbook: Workbook,
  record: CensusExportRecord,
  sheetName: string,
  snapshotLabel?: string
): void => {
  const sheet = workbook.addWorksheet(sheetName, {
    pageSetup: { paperSize: 9, orientation: 'landscape' },
  });

  let currentRow = 1;
  currentRow = addHeaderSection(sheet, record, currentRow, snapshotLabel);
  currentRow++;

  const stats = calculateStats(record.beds);
  currentRow = addSummarySection(sheet, record, stats, currentRow);
  currentRow++;

  currentRow = addCensusTable(sheet, record, currentRow);
  currentRow++;

  currentRow = addMovementTable(
    sheet,
    DISCHARGES_TABLE,
    filterDischargesForCensusExport(record.discharges, record.date),
    currentRow
  );
  currentRow++;

  currentRow = addMovementTable(
    sheet,
    TRANSFERS_TABLE,
    filterTransfersForCensusExport(record.transfers, record.date),
    currentRow
  );
  currentRow++;

  addMovementTable(sheet, CMA_TABLE, filterCmaForCensusExport(record.cma, record.date), currentRow);
  applyCensusDaySheetColumnLayout(sheet);
};
