import { MONTH_NAMES } from '@/constants/export';
import type { Workbook, Worksheet } from 'exceljs';
import { createWorkbook, BORDER_THIN } from '@/services/exporters/excelUtils';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import {
  addMonthlySummarySheet,
  buildComplianceFormulaCellValue,
  buildMonthlyCutoffLabel,
  CATEGORIES,
  resolveCudyrWorkbookLabels,
  sumBedGroupCounts,
  type CudyrWorkbookDaySummary,
  type CudyrWorkbookLabels,
  type CudyrWorkbookSummary,
  type CudyrWorkbookTotals,
  type ResolvedCudyrWorkbookLabels,
} from '@/features/cudyr/services/cudyrWorkbookSections';

const addDailySummaryTable = (
  sheet: Worksheet,
  totals: CudyrWorkbookTotals,
  labels: ResolvedCudyrWorkbookLabels,
  startRow: number
): number => {
  const { intermediaTotal, mediaTotal } = sumBedGroupCounts(totals);
  const headerRow = sheet.getRow(startRow);
  headerRow.values = ['CAT', labels.intermediaHeader, labels.mediaHeader, 'TOTAL'];
  headerRow.font = { bold: true };
  headerRow.alignment = { horizontal: 'center' };
  ['A', 'B', 'C', 'D'].forEach(col => {
    const cell = sheet.getCell(`${col}${startRow}`);
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
    cell.border = BORDER_THIN;
  });

  let currentRow = startRow + 1;
  CATEGORIES.forEach(cat => {
    const row = sheet.getRow(currentRow);
    const intermediaCount = totals.categories[cat]?.intermedia ?? 0;
    const mediaCount = totals.categories[cat]?.media ?? 0;
    row.values = [cat, intermediaCount, mediaCount, intermediaCount + mediaCount];
    row.alignment = { horizontal: 'center' };
    ['A', 'B', 'C', 'D'].forEach(col => {
      sheet.getCell(`${col}${currentRow}`).border = BORDER_THIN;
    });
    currentRow++;
  });

  const totalRow = sheet.getRow(currentRow);
  totalRow.values = ['TOTAL', intermediaTotal, mediaTotal, intermediaTotal + mediaTotal];
  totalRow.font = { bold: true };
  totalRow.alignment = { horizontal: 'center' };
  ['A', 'B', 'C', 'D'].forEach(col => {
    const cell = sheet.getCell(`${col}${currentRow}`);
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    cell.border = BORDER_THIN;
  });

  return currentRow + 1;
};

const addDailyOccupationStats = (
  sheet: Worksheet,
  eligibleCount: number,
  categorizedCount: number,
  labels: ResolvedCudyrWorkbookLabels,
  startRow: number
): number => {
  const sectionRow = sheet.getRow(startRow);
  sectionRow.values = [labels.dailyStatsTitle];
  sectionRow.font = { bold: true, size: 11 };
  sheet.mergeCells(`A${startRow}:D${startRow}`);

  const eligibleRow = sheet.getRow(startRow + 1);
  eligibleRow.values = [labels.dailyEligibleLabel, eligibleCount];
  eligibleRow.getCell(1).font = { bold: true };
  eligibleRow.getCell(2).alignment = { horizontal: 'center' };

  const categorizedRow = sheet.getRow(startRow + 2);
  categorizedRow.values = [labels.categorizedLabel, categorizedCount];
  categorizedRow.getCell(1).font = { bold: true };
  categorizedRow.getCell(2).alignment = { horizontal: 'center' };

  const indexRow = sheet.getRow(startRow + 3);
  indexRow.values = [labels.indexLabel];
  indexRow.getCell(1).font = { bold: true };

  const indexCell = sheet.getCell(`B${startRow + 3}`);
  indexCell.value = buildComplianceFormulaCellValue(
    startRow + 1,
    startRow + 2,
    eligibleCount,
    categorizedCount,
    labels.emptyDenominatorBlank
  );
  indexCell.numFmt = '0"%"';
  indexCell.alignment = { horizontal: 'center' };

  return startRow + 4;
};

const addDailySheets = (
  workbook: Workbook,
  dailySummaries: CudyrWorkbookDaySummary[],
  labels: ResolvedCudyrWorkbookLabels
): string[] => {
  const dailySheetNames: string[] = [];

  dailySummaries.forEach(daySummary => {
    const sheetName = formatDateDDMMYYYY(daySummary.date);
    dailySheetNames.push(sheetName);

    const daySheet = workbook.addWorksheet(sheetName);
    daySheet.views = [{ state: 'frozen', xSplit: 2, ySplit: 3 }];
    daySheet.columns = [{ width: 22 }, { width: 10 }, { width: 10 }, { width: 10 }];
    daySheet.getCell('A1').value = `CUDYR Diario del Registro - ${sheetName}`;
    daySheet.getCell('A1').font = { bold: true, size: 12 };
    daySheet.mergeCells('A1:D1');

    addDailySummaryTable(daySheet, daySummary.totals, labels, 3);
    addDailyOccupationStats(
      daySheet,
      daySummary.totals.eligible,
      daySummary.totals.categorized,
      labels,
      18
    );
  });

  return dailySheetNames;
};

export interface BuildCudyrWorkbookParams {
  year: number;
  month: number;
  endDate?: string;
  monthlySummary: CudyrWorkbookSummary;
  labels?: CudyrWorkbookLabels;
  afterSummary?: (workbook: Workbook) => void;
}

export type { CudyrWorkbookDaySummary, CudyrWorkbookLabels, CudyrWorkbookSummary };

export const buildCudyrWorkbook = async ({
  year,
  month,
  endDate,
  monthlySummary,
  labels,
  afterSummary,
}: BuildCudyrWorkbookParams): Promise<{ workbook: Workbook; fileName: string }> => {
  const resolvedLabels = resolveCudyrWorkbookLabels(labels);
  const workbook = await createWorkbook();
  workbook.creator = 'Hospital Hanga Roa';
  workbook.created = new Date();
  workbook.views = [
    {
      x: 0,
      y: 0,
      width: 24_000,
      height: 16_000,
      activeTab: 0,
      firstSheet: 0,
      visibility: 'visible',
    },
  ];

  const dailySheetNames = monthlySummary.dailySummaries.map(daySummary =>
    formatDateDDMMYYYY(daySummary.date)
  );
  addMonthlySummarySheet(
    workbook,
    year,
    month,
    endDate,
    monthlySummary,
    dailySheetNames,
    resolvedLabels,
    BORDER_THIN
  );
  afterSummary?.(workbook);
  addDailySheets(workbook, monthlySummary.dailySummaries, resolvedLabels);

  return {
    workbook,
    fileName: `CUDYR_Mensual_${MONTH_NAMES[month - 1]}_${year}_${buildMonthlyCutoffLabel(year, month, endDate).replaceAll(' ', '_')}.xlsx`,
  };
};
