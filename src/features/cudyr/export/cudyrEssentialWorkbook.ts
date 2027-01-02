import type { Workbook, Worksheet } from 'exceljs';
import type { CudyrReportDataset, CudyrReportRow } from '@/types/domain/cudyrReport';
import { generateDateRange } from '@/utils/dateRangeUtils';
import { downloadBlob } from '@/utils/downloadBlob';
import { recordE2EDownloadArtifact } from '@/shared/runtime/e2eRuntime';
import { XLSX_MIME_TYPE, validateExcelExport } from '@/utils/excelValidation';
import { resolveCudyrPendingStatus } from '@/domain/cudyr/cudyrPending';
import { cudyrCensusAccepted } from '@/services/cudyr/cudyrCensusApproval';
import { cudyrArchiveCoverage } from '@/services/cudyr/cudyrArchiveCoverage';
import { cudyrReportTotals } from '@/services/cudyr/cudyrReportModel';
import { buildCudyrWorkbook } from '@/features/cudyr/services/cudyrWorkbookBuilder';
import { CATEGORIES } from '@/features/cudyr/services/cudyrWorkbookSections';
import {
  CUDYR_ELIGIBILITY_LABELS,
  CUDYR_MODALITY_LABELS,
  cudyrControlStatus,
} from '@/features/cudyr/services/cudyrReportPresentation';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import { getNextDay } from '@/utils/clinicalDayUtils';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import {
  loadCudyrSupplements,
  type ArchivedCudyrSupplement,
} from '@/services/cudyr/cudyrSupplementService';
import { callCudyrFunction } from '@/services/cudyr/cudyrFunctionsCall';
import { readInCudyrWorker } from '@/services/cudyr/cudyrSupplementFile';
import { cudyrExcelDateText, cudyrExcelMoment, type CudyrSourceSheet } from './cudyrExportSupport';

/** Verify exported totals against HHR and reconcile monthly counts with the daily sheets. */
export const validateCudyrWorkbookTotals = (
  workbook: Workbook,
  data: CudyrReportDataset,
  dates: string[]
) => {
  const fail = () => {
    throw new Error('Los totales del Excel no coinciden con HHR. Actualice antes de descargar.');
  };
  const number = (sheet: Worksheet, address: string) => {
    const cell = sheet.getCell(address);
    const value = cell.formula ? cell.result : cell.value;
    if (value === null || value === undefined || value === '') return null;
    if (typeof value !== 'number' && typeof value !== 'string') fail();
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) fail();
    return numeric;
  };
  const check = (sheet: Worksheet, rows: CudyrReportDataset['rows'], firstCountRow: number) => {
    const totals = cudyrReportTotals(rows);
    const eligible = number(sheet, `B${firstCountRow}`);
    const categorized = number(sheet, `B${firstCountRow + 1}`);
    if ((eligible ?? 0) !== totals.eligible || (categorized ?? 0) !== totals.categorized) fail();
    const percent = number(sheet, `B${firstCountRow + 2}`);
    if (
      percent !==
      (totals.eligible ? Math.round((100 * totals.categorized) / totals.eligible) : null)
    )
      fail();
    CATEGORIES.forEach((category, index) => {
      const expected = totals.categories[category] ?? { intermedia: 0, media: 0 };
      if (
        (number(sheet, `B${index + 4}`) ?? 0) !== expected.intermedia ||
        (number(sheet, `C${index + 4}`) ?? 0) !== expected.media ||
        (number(sheet, `D${index + 4}`) ?? 0) !== expected.intermedia + expected.media
      )
        fail();
    });
    const intermedia = CATEGORIES.reduce(
      (sum, category) => sum + (totals.categories[category]?.intermedia ?? 0),
      0
    );
    const media = CATEGORIES.reduce(
      (sum, category) => sum + (totals.categories[category]?.media ?? 0),
      0
    );
    if (
      (number(sheet, 'B16') ?? 0) !== intermedia ||
      (number(sheet, 'C16') ?? 0) !== media ||
      (number(sheet, 'D16') ?? 0) !== totals.categorized
    )
      fail();
    return { eligible: eligible ?? 0, categorized: categorized ?? 0 };
  };
  let dailyEligible = 0,
    dailyCategorized = 0;
  for (const date of dates) {
    const sheet = workbook.getWorksheet(formatDateDDMMYYYY(date));
    if (!sheet) return fail();
    const totals = check(
      sheet,
      data.rows.filter(row => row.date === date),
      19
    );
    dailyEligible += totals.eligible;
    dailyCategorized += totals.categorized;
  }
  const summary = workbook.getWorksheet('Resumen CUDYR Mensual');
  if (!summary) return fail();
  const totals = check(
    summary,
    data.rows.filter(row => dates.includes(row.date)),
    20
  );
  if (totals.eligible !== dailyEligible || totals.categorized !== dailyCategorized) fail();
};

/** Below the unchanged daily grid; strings stay literal, never executable Excel formulas. */
export const addCudyrEssentialDetail = (sheet: Worksheet, rows: CudyrReportRow[]) => {
  const headers = [
    'Cama · Eloísa',
    'Tipo de cama',
    'Paciente',
    'RUT o documento',
    'Categoría',
    'Ingreso hospitalario · Rapa Nui',
    'Registro CUDYR · autor / fecha y hora',
    'Estado CUDYR',
    'Elegibilidad',
    'Criterio / motivo de exclusión',
  ];
  const widths = [28, 22, 34, 20, 11, 25, 32, 25, 18, 46];
  widths.forEach((width, index) => {
    sheet.getColumn(index + 1).width = width;
  });
  sheet.mergeCells('A23:J23');
  sheet.getCell('A23').value =
    'Detalle del censo · excluidos y casos por revisar fuera del cumplimiento';
  sheet.getCell('A23').font = { bold: true, size: 11 };
  sheet.getRow(24).values = headers;
  sheet.getRow(24).height = 32;
  sheet.getRow(24).eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FF000000' }, size: 11 };
    cell.border = { bottom: { style: 'thin' } };
    cell.alignment = { vertical: 'middle', wrapText: true };
  });
  rows
    .filter(row => !row.resolvedSystemDeparture)
    .forEach((row, index) => {
      const detail = sheet.getRow(25 + index);
      detail.values = [
        row.bedName || row.bedId,
        row.modality === 'hospitalizacion' && row.group !== 'sin_grupo'
          ? row.group === 'intermedia'
            ? 'Cama intermedia'
            : 'Cama media'
          : CUDYR_MODALITY_LABELS[row.modality],
        row.patientName,
        row.rut,
        row.evaluation?.category || null,
        row.hospitalAdmissionAt ? cudyrExcelMoment(row.hospitalAdmissionAt) : 'Por confirmar',
        row.evaluation
          ? [
              row.evaluation.author.trim(),
              row.evaluation.recordedAt && cudyrExcelMoment(row.evaluation.recordedAt),
            ]
              .filter(Boolean)
              .join('\n') || 'No informado'
          : null,
        row.eligibility === 'no_elegible' && !row.evaluation
          ? 'No aplica'
          : cudyrControlStatus(row),
        CUDYR_ELIGIBILITY_LABELS[row.eligibility],
        cudyrExcelDateText(row.eligibilityReason),
      ];
      detail.eachCell(cell => {
        cell.font = { size: 11, color: { argb: 'FF000000' } };
        cell.alignment = { vertical: 'top', wrapText: true };
        if (typeof cell.value === 'string') cell.numFmt = '@';
      });
      let lines = 1;
      detail.eachCell((cell, column) => {
        const text = String(cell.value ?? '');
        const colWidth = widths[column - 1] ?? 12;
        lines = Math.max(
          lines,
          text
            .split('\n')
            .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / (colWidth - 2))), 0)
        );
      });
      detail.height = Math.max(36, lines * 15 + 8);
    });
  sheet.views = [{ state: 'frozen', xSplit: 3, ySplit: 0 }];
  sheet.autoFilter = { from: 'A24', to: `J${Math.max(24, sheet.rowCount)}` };
  sheet.pageSetup = {
    paperSize: 9,
    orientation: 'landscape',
    fitToPage: false,
    scale: 100,
    fitToWidth: 0,
    fitToHeight: 0,
    printArea: `A1:J${sheet.rowCount}`,
  };
};

export const selectCudyrSourceReports = (
  data: CudyrReportDataset,
  reports: ArchivedCudyrSupplement[]
) => {
  const used = new Set(
    data.rows.flatMap(row => (row.monthlyEvidence ? [row.monthlyEvidence.reportId] : []))
  );
  if ([...used].some(id => !reports.some(report => report.id === id)))
    throw new Error(
      'Falta un informe original utilizado en este período. Actualice antes de descargar.'
    );
  const month = data.from.slice(0, 7);
  const current = reports
    .filter(report => report.month === month)
    .sort((a, b) => b.importedAt.localeCompare(a.importedAt));
  const selected = reports.filter(report => used.has(report.id));
  if (!selected.some(report => report.month === month) && current[0]) selected.push(current[0]);
  const unique = new Map<string, ArchivedCudyrSupplement & { equivalentReportIds: string[] }>();
  for (const report of selected.sort(
    (a, b) => a.month.localeCompare(b.month) || a.importedAt.localeCompare(b.importedAt)
  )) {
    const duplicate = unique.get(report.file.sha256);
    if (duplicate) {
      if (duplicate.month !== report.month)
        throw new Error('El mes del informe de Eloísa no coincide entre copias del archivo.');
      duplicate.equivalentReportIds.push(report.id);
    } else {
      unique.set(report.file.sha256, { ...report, equivalentReportIds: [report.id] });
    }
  }
  return [...unique.values()];
};

const readSourceMatrix = (
  buffer: ArrayBuffer,
  signal: AbortSignal
): Promise<CudyrSourceSheet['matrix']> =>
  readInCudyrWorker(
    { buffer, kind: 'workbook' },
    signal,
    'No se pudo leer el informe original.',
    (data: { kind?: string; matrix?: CudyrSourceSheet['matrix']; error?: string }) => {
      if (data.kind === 'workbook' && data.matrix) return data.matrix;
      throw new Error(data.error || 'Informe original no válido.');
    }
  );

export const loadCudyrSourceSheets = async (data: CudyrReportDataset, signal: AbortSignal) => {
  const guard = guardAuthoringSession({ signal });
  const { check } = guard;
  check();
  const reports = await loadCudyrSupplements(data.from, getNextDay(data.to), signal);
  check();
  const selected = selectCudyrSourceReports(data, reports);
  const sources: CudyrSourceSheet[] = [];
  for (const archive of selected) {
    const file = await callCudyrFunction<ArchivedCudyrSupplement['file'] & { base64: string }>(
      'readCudyrHistory',
      { kind: 'monthly-supplement-file', id: archive.id },
      guard
    );
    if (
      file.sha256 !== archive.file.sha256 ||
      typeof file.base64 !== 'string' ||
      file.base64.length > 349528
    )
      throw new Error('No se pudo verificar el informe original.');
    const buffer = Uint8Array.from(atob(file.base64), character => character.charCodeAt(0)).buffer;
    sources.push({
      month: archive.month,
      reportId: archive.id,
      equivalentReportIds: archive.equivalentReportIds,
      file,
      matrix: await readSourceMatrix(buffer, signal),
    });
  }
  check();
  return sources;
};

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
export const downloadCudyrEssential = async (
  data: CudyrReportDataset,
  loadSources: typeof loadCudyrSourceSheets = loadCudyrSourceSheets
) => {
  const sources = await loadSources(data, new AbortController().signal);
  const { workbook, fileName } = await buildCudyrEssentialWorkbook(data, sources);
  const buffer = await workbook.xlsx.writeBuffer();
  if (!validateExcelExport(buffer, fileName).valid) throw new Error('Excel no válido.');
  const blob = new Blob([buffer], { type: XLSX_MIME_TYPE });
  recordE2EDownloadArtifact({ filename: fileName, blobSize: blob.size, blobType: blob.type });
  downloadBlob(blob, fileName);
};
