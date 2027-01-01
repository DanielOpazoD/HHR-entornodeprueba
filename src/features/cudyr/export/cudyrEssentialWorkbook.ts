import type { Worksheet } from 'exceljs';
import type { CudyrReportDataset } from '@/types/domain/cudyrReport';
import { generateDateRange } from '@/utils/dateRangeUtils';
import { downloadBlob } from '@/utils/downloadBlob';
import { recordE2EDownloadArtifact } from '@/shared/runtime/e2eRuntime';
import { XLSX_MIME_TYPE, validateExcelExport } from '@/utils/excelValidation';
import { resolveCudyrPendingStatus } from '@/domain/cudyr/cudyrPending';
import { cudyrCensusAccepted } from '@/services/cudyr/cudyrCensusApproval';
import { cudyrArchiveCoverage } from '@/services/cudyr/cudyrArchiveCoverage';
import { cudyrReportTotals } from '@/services/cudyr/cudyrReportModel';
import { buildCudyrWorkbook } from '@/features/cudyr/services/cudyrWorkbookBuilder';
import { validateCudyrWorkbookTotals } from './cudyrWorkbookValidation';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import { addCudyrEssentialDetail } from './cudyrEssentialDetail';
import type { CudyrSourceSheet } from './cudyrExportSupport';
import { loadCudyrSourceSheets } from './cudyrSourceLoader';

const note = (sheet: Worksheet, row: number, value: string, height = 30) => {
  sheet.mergeCells(`A${row}:D${row}`);
  const cell = sheet.getCell(`A${row}`);
  cell.value = value;
  cell.font = { size: 10, color: { argb: 'FF475569' } };
  cell.alignment = { wrapText: true, vertical: 'middle' };
  sheet.getRow(row).height = height;
};

/** Same report rows as the screen: no reads or new eligibility decisions during download. */
export const buildCudyrEssentialWorkbook = async (
  data: CudyrReportDataset,
  sources?: CudyrSourceSheet[]
) => {
  if (data.issues.length || data.coverage.some(day => day.state === 'error'))
    throw new Error('No se completó la lectura. Actualice antes de descargar.');
  const [year, month] = data.from.split('-').map(Number);
  if (
    year === undefined ||
    month === undefined ||
    !Number.isFinite(year) ||
    !Number.isFinite(month)
  )
    throw new Error('Seleccione un período dentro del mismo mes.');
  const dates = generateDateRange(year, month).filter(date => date >= data.from && date <= data.to);
  if (!dates.length || data.from.slice(0, 7) !== data.to.slice(0, 7))
    throw new Error('Seleccione un período dentro del mismo mes.');
  const byDay = new Map(dates.map(date => [date, data.rows.filter(row => row.date === date)]));
  const dailyTotals = new Map(dates.map(date => [date, cudyrReportTotals(byDay.get(date)!)]));
  const total = cudyrReportTotals([...byDay.values()].flat());
  // The source-table parser and annotations are optional; keep them outside the core export.
  const addSourceSheets = sources?.length
    ? (await import('./cudyrSourceWorkbook')).addCudyrSourceSheets
    : undefined;
  const { workbook, fileName } = await buildCudyrWorkbook({
    year,
    month,
    endDate: data.to,
    labels: {
      intermediaHeader: 'Cama intermedia',
      mediaHeader: 'Cama media',
      dailyStatsTitle: 'Cumplimiento · pacientes elegibles',
      dailyEligibleLabel: 'Pacientes elegibles',
      monthlyStatsTitle: 'Cumplimiento acumulado',
      monthlyEligibleLabel: 'Pacientes-día elegibles',
      categorizedLabel: 'Con CUDYR registrado',
      indexLabel: 'Cumplimiento CUDYR',
      emptyDenominatorBlank: true,
    },
    afterSummary: sources
      ? workbook => {
          if (addSourceSheets)
            return addSourceSheets(workbook, sources, data.from.slice(0, 7), data.rows);
          workbook.addWorksheet('Eloísa · sin archivo').getCell('A1').value =
            'Informe original de Eloísa no guardado para este período.';
        }
      : undefined,
    monthlySummary: {
      totals: total,
      dailySummaries: dates.map(date => ({ date, totals: dailyTotals.get(date)! })),
    },
  });
  workbook.created = new Date(data.generatedAt);
  const verification = cudyrArchiveCoverage(data, new Date(data.generatedAt));
  const states = dates.map(date => {
    const day = data.coverage.find(item => item.date === date);
    const rows = byDay.get(date)!;
    const counts = dailyTotals.get(date)!;
    const pending = resolveCudyrPendingStatus(date, new Date(data.generatedAt)).phase !== 'overdue';
    const state =
      !day || day.state !== 'disponible'
        ? 'Sin censo · cálculo incompleto'
        : pending
          ? 'Ventana de aplicación abierta · fuera del cumplimiento'
          : counts.review
            ? 'Elegibilidad por revisar'
            : !cudyrCensusAccepted(day) ||
                verification.find(item => item.date === date)?.state !== 'complete'
              ? 'Censo o CUDYR por verificar'
              : day.reconstructionApproval
                ? 'Oficial'
                : 'Verificado con Eloísa';
    const sheet = workbook.getWorksheet(formatDateDDMMYYYY(date))!;
    sheet.getCell('A1').value = `CUDYR · turno noche ${formatDateDDMMYYYY(date)}`;
    note(sheet, 2, state);
    if (pending || ((!day || day.state !== 'disponible') && !rows.length)) {
      sheet.getCell('B19').value = null;
      sheet.getCell('B20').value = null;
      for (let row = 4; row <= 16; row++)
        for (const column of ['B', 'C', 'D']) sheet.getCell(`${column}${row}`).value = null;
    }
    addCudyrEssentialDetail(sheet, rows);
    const reasons = [...new Set(rows.map(row => row.evaluation?.adjustmentReason).filter(Boolean))];
    if (reasons.length) {
      const exception = sheet.addRow([`Excepción CUDYR: ${reasons.join(' · ')}`]);
      sheet.mergeCells(exception.number, 1, exception.number, 4);
      exception.height = 45;
      exception.alignment = { wrapText: true, vertical: 'middle' };
    }
    return { date, state, pending, available: day?.state === 'disponible' };
  });
  workbook.worksheets.forEach(sheet => {
    if (sheet.name.startsWith('Eloísa ')) return;
    sheet.getRow(3).height = 30;
    sheet.getRow(3).alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    sheet.getRow(1).height = 38;
    sheet.getCell('A1').alignment = { vertical: 'middle', wrapText: true };
  });
  const summary = workbook.getWorksheet('Resumen CUDYR Mensual')!;
  summary.columns = [34, 22, 22, 14].map(width => ({ width }));
  summary.getCell('A1').value =
    `CUDYR mensual · ${formatDateDDMMYYYY(data.from)} al ${formatDateDDMMYYYY(data.to)}`;
  const unresolved = states.filter(
    item => !item.pending && !['Verificado con Eloísa', 'Oficial'].includes(item.state)
  );
  note(
    summary,
    2,
    unresolved.length
      ? `Cálculo con información disponible · ${unresolved.length} días por verificar.`
      : 'Categorías A1–D3 · solo pacientes elegibles con CUDYR registrado'
  );
  const notes = [
    total.eligible
      ? `${total.categorized} / ${total.eligible} pacientes-día elegibles = ${Math.round((100 * total.categorized) / total.eligible)}%. Acumulado ponderado por pacientes-día.`
      : 'Sin pacientes-día elegibles en el período; no se calcula porcentaje.',
    'Elegibilidad: al menos 8 horas desde el ingreso hospitalario al corte virtual de las 01:00 del día siguiente al censo.',
    'No elegibles: RN sano en cuna; Urgencias/UEA; CMA en pabellón u hospitalización; exclusión manual justificada.',
  ];
  notes.forEach((value, index) => note(summary, 24 + index, value, 34));
  summary.pageSetup = {
    paperSize: 9,
    orientation: 'portrait',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    printArea: `A1:D${summary.rowCount}`,
  };
  validateCudyrWorkbookTotals(workbook, data, dates);
  return { workbook, fileName };
};
export const downloadCudyrEssential = async (data: CudyrReportDataset) => {
  const sources = await loadCudyrSourceSheets(data, new AbortController().signal);
  const { workbook, fileName } = await buildCudyrEssentialWorkbook(data, sources);
  const buffer = await workbook.xlsx.writeBuffer();
  if (!validateExcelExport(buffer, fileName).valid) throw new Error('Excel no válido.');
  const blob = new Blob([buffer], { type: XLSX_MIME_TYPE });
  recordE2EDownloadArtifact({ filename: fileName, blobSize: blob.size, blobType: blob.type });
  downloadBlob(blob, fileName);
};
