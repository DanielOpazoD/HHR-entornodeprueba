import type { Workbook, Worksheet } from 'exceljs';
import type { CudyrReportTotals } from '@/types/domain/cudyrReport';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import type { CudyrCategory } from './cudyrSummary';

export type CudyrWorkbookTotals = Pick<
  CudyrReportTotals,
  'categories' | 'eligible' | 'categorized'
>;

export interface CudyrWorkbookDaySummary {
  date: string;
  totals: CudyrWorkbookTotals;
}

export interface CudyrWorkbookSummary {
  totals: CudyrWorkbookTotals;
  dailySummaries: CudyrWorkbookDaySummary[];
}

export interface CudyrWorkbookLabels {
  intermediaHeader?: string;
  mediaHeader?: string;
  dailyStatsTitle?: string;
  dailyEligibleLabel?: string;
  monthlyStatsTitle?: string;
  monthlyEligibleLabel?: string;
  categorizedLabel?: string;
  indexLabel?: string;
  emptyDenominatorBlank?: boolean;
}

export interface ResolvedCudyrWorkbookLabels {
  intermediaHeader: string;
  mediaHeader: string;
  dailyStatsTitle: string;
  dailyEligibleLabel: string;
  monthlyStatsTitle: string;
  monthlyEligibleLabel: string;
  categorizedLabel: string;
  indexLabel: string;
  emptyDenominatorBlank: boolean;
}

export const resolveCudyrWorkbookLabels = (
  labels: CudyrWorkbookLabels = {}
): ResolvedCudyrWorkbookLabels => ({
  intermediaHeader: labels.intermediaHeader ?? 'INTERMEDIAS',
  mediaHeader: labels.mediaHeader ?? 'MEDIAS',
  dailyStatsTitle: labels.dailyStatsTitle ?? 'Estadisticas de Ocupacion',
  dailyEligibleLabel: labels.dailyEligibleLabel ?? 'Pacientes-día elegibles conocidos',
  monthlyStatsTitle: labels.monthlyStatsTitle ?? 'Estadisticas de Ocupacion (Acumulado)',
  monthlyEligibleLabel: labels.monthlyEligibleLabel ?? 'Pacientes-día elegibles conocidos',
  categorizedLabel: labels.categorizedLabel ?? 'Pacientes Categorizados',
  indexLabel: labels.indexLabel ?? 'Categorizados / elegibles conocidos',
  emptyDenominatorBlank: labels.emptyDenominatorBlank ?? false,
});

export const CATEGORIES: CudyrCategory[] = [
  'A1',
  'A2',
  'A3',
  'B1',
  'B2',
  'B3',
  'C1',
  'C2',
  'C3',
  'D1',
  'D2',
  'D3',
];

export const MONTHS_ES = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
];

const DAILY_SHEET_CATEGORY_START_ROW = 4;
const DAILY_SHEET_ELIGIBLE_ROW = 19;
const DAILY_SHEET_CATEGORIZED_ROW = 20;

export const sumBedGroupCounts = (
  totals: CudyrWorkbookTotals
): { intermediaTotal: number; mediaTotal: number } =>
  CATEGORIES.reduce(
    (acc, category) => ({
      intermediaTotal: acc.intermediaTotal + (totals.categories[category]?.intermedia ?? 0),
      mediaTotal: acc.mediaTotal + (totals.categories[category]?.media ?? 0),
    }),
    { intermediaTotal: 0, mediaTotal: 0 }
  );

export const buildMonthlyCutoffLabel = (year: number, month: number, endDate?: string): string => {
  const endDateFormatted = endDate
    ? formatDateDDMMYYYY(endDate)
    : `${new Date(year, month, 0).getDate()}-${String(month).padStart(2, '0')}-${year}`;
  return `hasta el último registro disponible del ${endDateFormatted}`;
};

const escapeSheetName = (name: string): string => {
  if (/[^\w]/.test(name)) {
    return `'${name}'`;
  }
  return name;
};

export const safeResult = (value: number | string): number | string => (value === 0 ? '0' : value);

export const buildComplianceFormulaCellValue = (
  eligibleRow: number,
  categorizedRow: number,
  eligibleCount: number,
  categorizedCount: number,
  emptyDenominatorBlank: boolean
): { formula: string; result: number | string } => {
  const indexVal = eligibleCount > 0 ? Math.round((categorizedCount / eligibleCount) * 100) : 0;
  if (emptyDenominatorBlank) {
    return {
      formula: `IF(B${eligibleRow}=0,"",ROUND(B${categorizedRow}/B${eligibleRow}*100,0))`,
      result: eligibleCount > 0 ? indexVal : '',
    };
  }
  return {
    formula: `IF(B${eligibleRow}=0,0,ROUND(B${categorizedRow}/B${eligibleRow}*100,0))`,
    result: safeResult(indexVal),
  };
};

const addMonthlySummaryTableWithFormulas = (
  sheet: Worksheet,
  sheetNames: string[],
  startRow: number,
  totals: CudyrWorkbookTotals,
  labels: ResolvedCudyrWorkbookLabels,
  borderThin: Partial<import('exceljs').Borders>
): number => {
  const { intermediaTotal, mediaTotal } = sumBedGroupCounts(totals);
  const headerRow = sheet.getRow(startRow);
  headerRow.values = ['CAT', labels.intermediaHeader, labels.mediaHeader, 'TOTAL'];
  headerRow.font = { bold: true };
  headerRow.alignment = { horizontal: 'center' };
  ['A', 'B', 'C', 'D'].forEach(col => {
    const cell = sheet.getCell(`${col}${startRow}`);
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
    cell.border = borderThin;
  });

  let currentRow = startRow + 1;
  CATEGORIES.forEach((category, index) => {
    const dailyDataRow = DAILY_SHEET_CATEGORY_START_ROW + index;
    const row = sheet.getRow(currentRow);
    const intermediaValue = totals.categories[category]?.intermedia ?? 0;
    const mediaValue = totals.categories[category]?.media ?? 0;
    const totalValue = intermediaValue + mediaValue;

    row.getCell(1).value = category;
    row.getCell(1).alignment = { horizontal: 'center' };
    row.getCell(1).border = borderThin;

    row.getCell(2).value = {
      formula: sheetNames.map(name => `${escapeSheetName(name)}!B${dailyDataRow}`).join('+'),
      result: safeResult(intermediaValue),
    };
    row.getCell(2).alignment = { horizontal: 'center' };
    row.getCell(2).border = borderThin;

    row.getCell(3).value = {
      formula: sheetNames.map(name => `${escapeSheetName(name)}!C${dailyDataRow}`).join('+'),
      result: safeResult(mediaValue),
    };
    row.getCell(3).alignment = { horizontal: 'center' };
    row.getCell(3).border = borderThin;

    row.getCell(4).value = {
      formula: `B${currentRow}+C${currentRow}`,
      result: safeResult(totalValue),
    };
    row.getCell(4).alignment = { horizontal: 'center' };
    row.getCell(4).border = borderThin;

    currentRow++;
  });

  const totalRow = sheet.getRow(currentRow);
  totalRow.getCell(1).value = 'TOTAL';
  totalRow.getCell(1).font = { bold: true };
  totalRow.getCell(1).alignment = { horizontal: 'center' };
  totalRow.getCell(1).border = borderThin;

  for (const [column, value] of [
    ['B', intermediaTotal],
    ['C', mediaTotal],
    ['D', intermediaTotal + mediaTotal],
  ] as const) {
    const cell = totalRow.getCell(column);
    cell.value = {
      formula: `SUM(${column}${startRow + 1}:${column}${currentRow - 1})`,
      result: safeResult(value),
    };
    cell.font = { bold: true };
    cell.alignment = { horizontal: 'center' };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    cell.border = borderThin;
  }

  return currentRow + 1;
};

const addMonthlyOccupationStatsWithFormulas = (
  sheet: Worksheet,
  sheetNames: string[],
  startRow: number,
  totalEligible: number,
  totalCategorized: number,
  labels: ResolvedCudyrWorkbookLabels
) => {
  const sectionRow = sheet.getRow(startRow);
  sectionRow.values = [labels.monthlyStatsTitle];
  sectionRow.font = { bold: true, size: 11 };
  sheet.mergeCells(`A${startRow}:D${startRow}`);

  const eligibleRow = sheet.getRow(startRow + 1);
  eligibleRow.getCell(1).value = labels.monthlyEligibleLabel;
  eligibleRow.getCell(1).font = { bold: true };
  eligibleRow.getCell(2).value = {
    formula: sheetNames
      .map(name => `${escapeSheetName(name)}!B${DAILY_SHEET_ELIGIBLE_ROW}`)
      .join('+'),
    result: safeResult(totalEligible),
  };
  eligibleRow.getCell(2).alignment = { horizontal: 'center' };

  const categorizedRow = sheet.getRow(startRow + 2);
  categorizedRow.getCell(1).value = labels.categorizedLabel;
  categorizedRow.getCell(1).font = { bold: true };
  categorizedRow.getCell(2).value = {
    formula: sheetNames
      .map(name => `${escapeSheetName(name)}!B${DAILY_SHEET_CATEGORIZED_ROW}`)
      .join('+'),
    result: safeResult(totalCategorized),
  };
  categorizedRow.getCell(2).alignment = { horizontal: 'center' };

  const indexRow = sheet.getRow(startRow + 3);
  indexRow.getCell(1).value = labels.indexLabel;
  indexRow.getCell(1).font = { bold: true };
  indexRow.getCell(2).value = buildComplianceFormulaCellValue(
    startRow + 1,
    startRow + 2,
    totalEligible,
    totalCategorized,
    labels.emptyDenominatorBlank
  );
  indexRow.getCell(2).numFmt = '0"%"';
  indexRow.getCell(2).alignment = { horizontal: 'center' };
};

export const addMonthlySummarySheet = (
  workbook: Workbook,
  year: number,
  month: number,
  endDate: string | undefined,
  monthlySummary: CudyrWorkbookSummary,
  dailySheetNames: string[],
  labels: ResolvedCudyrWorkbookLabels,
  borderThin: Partial<import('exceljs').Borders>
): void => {
  const summarySheet = workbook.addWorksheet('Resumen CUDYR Mensual', {
    properties: { tabColor: { argb: 'FF4CAF50' } },
  });
  summarySheet.views = [{ state: 'frozen', ySplit: 2 }];
  summarySheet.columns = [{ width: 22 }, { width: 10 }, { width: 10 }, { width: 10 }];

  summarySheet.getCell('A1').value =
    `Resumen CUDYR mensual - ${MONTHS_ES[month - 1]} ${year} (${buildMonthlyCutoffLabel(year, month, endDate)})`;
  summarySheet.getCell('A1').font = { bold: true, size: 14 };
  summarySheet.mergeCells('A1:D1');

  if (dailySheetNames.length === 0) {
    summarySheet.getCell('A3').value = 'No hay datos para el periodo seleccionado.';
    summarySheet.getCell('A3').font = { italic: true, color: { argb: 'FF888888' } };
    return;
  }

  const summaryTableEndRow =
    addMonthlySummaryTableWithFormulas(
      summarySheet,
      dailySheetNames,
      3,
      monthlySummary.totals,
      labels,
      borderThin
    ) + 2;

  addMonthlyOccupationStatsWithFormulas(
    summarySheet,
    dailySheetNames,
    summaryTableEndRow,
    monthlySummary.totals.eligible,
    monthlySummary.totals.categorized,
    labels
  );
};
