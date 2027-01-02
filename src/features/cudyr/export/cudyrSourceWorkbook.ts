import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import type { Cell, Workbook, Worksheet } from 'exceljs';
import type { CudyrReportDataset } from '@/types/domain/cudyrReport';
import type { CudyrSourceSheet } from './cudyrExportSupport';
export type { CudyrSourceSheet } from './cudyrExportSupport';
import { getPreviousDay } from '@/utils/clinicalDayUtils';
import { parseCudyrSupplementMatrix } from '@/services/cudyr/cudyrSupplementParser';
import { prepareCudyrSourceTable } from './cudyrSourceTable';
import { markCudyrSourceMovements } from './cudyrSourceMovements';
import { CUDYR_SOURCE_COLUMNS as columns } from './cudyrExportSupport';

/** Check original episodes and values independently of the presentation projection. */
export const validateCudyrSourceSheet = (
  sheet: Worksheet,
  source: CudyrSourceSheet,
  excerpt: boolean
) => {
  const parsed = parseCudyrSupplementMatrix(source.matrix);
  if (!parsed.ok) {
    // Unrecognized legacy layouts are copied verbatim, not projected into this table.
    if (!excerpt) return;
    throw new Error('No se pudo comprobar el extracto de Eloísa.');
  }
  if (parsed.report.month !== source.month)
    throw new Error('El mes del informe de Eloísa no coincide con el archivo guardado.');
  const fail = () => {
    throw new Error('El Excel no conserva todos los episodios y valores de Eloísa.');
  };
  const patients = parsed.report.patients.filter(
    p => !excerpt || p.days.some(d => d.sourceDay === 1 && d.originalValue)
  );
  const days = excerpt ? 1 : (parsed.report.patients[0]?.days.length ?? 0);
  if (sheet.rowCount !== patients.length + 6 || sheet.columnCount !== 8 + days) fail();
  patients.forEach((patient, index) => {
    const row = sheet.getRow(index + 2);
    const identity = [
      [1, patient.ordinal],
      [2, patient.patientName],
      [3, patient.document],
      [5, patient.diagnosis],
      [7, patient.service],
      [8, patient.dischargeCondition],
    ] as const;
    for (const [column, expected] of identity)
      if (row.getCell(column).text !== String(expected)) fail();
    for (const day of patient.days.filter(d => !excerpt || d.sourceDay === 1)) {
      const column = columns.firstDay + day.sourceDay - 1;
      if (sheet.getCell(1, column).text !== `Día ${day.sourceDay}`) fail();
      const value = row.getCell(column).value;
      // Only the explicitly added movement runs may be removed, never source content.
      const original =
        value && typeof value === 'object' && 'richText' in value
          ? value.richText
              .filter(run => !['▼ ', '▲ '].includes(run.text))
              .map(run => run.text)
              .join('')
          : row.getCell(column).text;
      if (original !== day.originalValue) fail();
    }
  });
};

const displayCellText = (cell: Cell) => {
  if (cell.value instanceof Date && cell.numFmt === 'dd-mm-yyyy') {
    // clinical-clock-allow instant-calendar-slice: Excel dd-mm-yyyy cells encode calendar dates in UTC, not clinical event instants.
    return cell.value.toISOString().slice(0, 10).split('-').reverse().join('-');
  }
  return cell.text;
};

/** Source widths are a starting point, not a constraint on readable values. */
export const fitCudyrSourceSheet = (
  sheet: Worksheet,
  layout: {
    widths: Array<number | undefined>;
    heights: Array<number | undefined>;
    merges: string[];
  }
) => {
  // Empty spacer rows are not visited by eachRow(), but their original height
  // is part of the source layout too.
  layout.heights.forEach((height, index) => {
    if (height && Number.isFinite(height) && height > 0)
      sheet.getRow(index + 1).height = Math.min(409, height);
  });
  const spans = new Map<string, { first: number; last: number }>();
  layout.merges.forEach(merge => {
    const [start, end = start] = merge.split(':');
    if (!start || !end) return;
    spans.set(start, {
      first: Number(sheet.getCell(start).col),
      last: Number(sheet.getCell(end).col),
    });
  });
  for (let column = 1; column <= sheet.columnCount; column++) {
    const original = layout.widths[column - 1];
    sheet.getColumn(column).width =
      original && Number.isFinite(original) && original > 0 ? Math.min(48, original) : 8;
  }
  const columnsFor = (address: string, column: number) =>
    spans.get(address) || { first: column, last: column };
  const widthFor = ({ first, last }: { first: number; last: number }) => {
    let width = 0;
    for (let column = first; column <= last; column++) width += sheet.getColumn(column).width!;
    return width;
  };
  // Size data columns before spanning titles, so a title cannot unnecessarily
  // widen the ordinal column before the patient/diagnosis columns are fitted.
  for (const merged of [false, true]) {
    sheet.eachRow(row => {
      row.eachCell(cell => {
        if (cell.isMerged !== merged || (merged && cell.master.address !== cell.address)) return;
        const span = columnsFor(cell.address, Number(cell.col));
        const longest = Math.max(
          ...displayCellText(cell)
            .split(/\r?\n/)
            .map(line => line.length)
        );
        const desired = Math.min(48, Math.max(8, longest + 2));
        const missing = desired - widthFor(span);
        if (missing > 0) sheet.getColumn(span.first).width! += missing;
      });
    });
  }
  sheet.eachRow(row => {
    let lines = 1;
    row.eachCell(cell => {
      if (cell.isMerged && cell.master.address !== cell.address) return;
      cell.alignment = { vertical: 'top', wrapText: true };
      if (typeof cell.value === 'string') cell.numFmt = '@';
      const width = Math.max(1, widthFor(columnsFor(cell.address, Number(cell.col))) - 2);
      lines = Math.max(
        lines,
        displayCellText(cell)
          .split(/\r?\n/)
          .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / width)), 0)
      );
    });
    const original = layout.heights[row.number - 1];
    row.height = Math.min(
      409,
      Math.max(18, lines * 15 + 4, original && Number.isFinite(original) ? original : 0)
    );
  });
};

/** Complete calendar-day source view with explicitly linked HHR exclusions annotated. */
export const addCudyrSourceSheets = (
  workbook: Workbook,
  sources: CudyrSourceSheet[],
  reportMonth: string,
  reportRows: CudyrReportDataset['rows'] = []
) => {
  if (!sources.length) {
    workbook.addWorksheet('Eloísa · sin archivo').getCell('A1').value =
      'Informe original de Eloísa no guardado para este período.';
    return;
  }
  const [year = NaN, month = NaN] = reportMonth.split('-').map(Number);
  const nextMonth = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 7);
  sources.forEach((original, index) => {
    const excerpt = original.month === nextMonth;
    // Equal source bytes may have several archive IDs. Normalize only the annotation copy.
    const reportIds = new Set([original.reportId, ...(original.equivalentReportIds || [])]);
    const linkedRows = original.reportId
      ? reportRows.map(row =>
          row.monthlyEvidence && reportIds.has(row.monthlyEvidence.reportId)
            ? { ...row, monthlyEvidence: { ...row.monthlyEvidence, reportId: original.reportId! } }
            : row
        )
      : reportRows;
    const prepared = prepareCudyrSourceTable(original, excerpt, linkedRows);
    const source = prepared.source;
    const sheet = workbook.addWorksheet(
      `Eloísa ${source.month}${sources.filter(s => s.month === source.month).length > 1 ? ` (${index + 1})` : ''}`
    );
    sheet.addRows(source.matrix.rows.map(row => row.map(value => (value === '' ? null : value))));
    Object.entries(source.matrix.formats).forEach(([address, format]) => {
      sheet.getCell(address).numFmt = format;
    });
    source.matrix.merges.forEach(merge => sheet.mergeCells(merge));
    sheet.eachRow(row =>
      row.eachCell(cell => {
        const format = (cell.numFmt || '')
          .replace(/"[^"]*"|\\.|_.|\*./g, '')
          .replace(/\[[^\]]*\]/g, '');
        if (cell.value instanceof Date || (typeof cell.value === 'number' && /[yd]/i.test(format)))
          cell.numFmt = /h|s/i.test(format) ? 'dd-mm-yyyy hh:mm:ss' : 'dd-mm-yyyy';
      })
    );
    if (prepared.patients) {
      markCudyrSourceMovements(
        sheet,
        original,
        prepared.patients,
        linkedRows,
        excerpt,
        prepared.allPatients
      );
      const statusColumn = columns.exclusion;
      prepared.patients.forEach((patient, index) => {
        const excluded = prepared.excludedDates.get(patient.sourceRow);
        const label = prepared.exclusionLabels?.get(patient.sourceRow);
        if (!excluded?.size || !label) return;
        const row = sheet.getRow(index + 2);
        const highlight = (column: number) => {
          row.getCell(column).fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFFFF4DC' },
          };
        };
        // Partial exclusion belongs to specific dates, not to the entire episode.
        if (label === 'Excluido') {
          for (let column = 1; column < columns.firstDay; column++) highlight(column);
        }
        for (const day of patient.days.filter(d => !excerpt || d.sourceDay === 1)) {
          if (!excluded.has(day.sourceDate)) continue;
          const column = columns.firstDay + day.sourceDay - 1;
          if (day.originalValue.trim()) highlight(column);
          const cell = row.getCell(column);
          cell.note = `${typeof cell.note === 'string' ? cell.note + '\n' : ''}${prepared.exclusionReasons?.get(patient.sourceRow)?.get(day.sourceDate)}. Aplicación ${formatDateDDMMYYYY(day.sourceDate)} → turno noche ${formatDateDDMMYYYY(getPreviousDay(day.sourceDate))}. Se conserva el valor de Eloísa.`;
        }
        highlight(statusColumn);
        row.getCell(statusColumn).font = { bold: true, color: { argb: 'FF854D0E' } };
        row.getCell(statusColumn).note = [...excluded]
          .sort()
          .map(
            date =>
              `${prepared.exclusionReasons?.get(patient.sourceRow)?.get(date)}: aplicación ${formatDateDDMMYYYY(date)} → turno noche ${formatDateDDMMYYYY(getPreviousDay(date))}`
          )
          .join('\n');
      });
      sheet.views = [{ state: 'frozen', xSplit: 4, ySplit: 1, topLeftCell: 'E2' }];
      sheet.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: prepared.patients.length + 1, column: sheet.columnCount },
      };
      sheet.getRow(1).font = { bold: true };
      const days = prepared.patients[0]?.days.filter(d => !excerpt || d.sourceDay === 1) || [];
      for (const day of days) {
        sheet.getCell(1, columns.firstDay + day.sourceDay - 1).note =
          `Fecha de aplicación en Eloísa: ${formatDateDDMMYYYY(day.sourceDate)}. Corresponde al turno nocturno del ${formatDateDDMMYYYY(getPreviousDay(day.sourceDate))}. Los símbolos de ingreso/egreso usan la fecha real del movimiento.`;
      }
      sheet.pageSetup.printTitlesRow = '1:1';
    }
    validateCudyrSourceSheet(sheet, original, excerpt);
    fitCudyrSourceSheet(sheet, source.matrix);
    sheet.getCell('A1').note =
      `Archivo original: ${source.file.name}\nHoja: ${source.matrix.sheet}\nSHA-256: ${source.file.sha256}` +
      (prepared.patients
        ? '\nPacientes y valores de Eloísa conservados en el período mostrado; exclusiones confirmadas en HHR resaltadas. Encabezado único y símbolos añadidos desde HHR. ' +
          prepared.label
        : '') +
      (excerpt
        ? '\nExtracto: solo el día 1 y sus filas con valores; archivo original guardado sin cambios.'
        : '');
    sheet.pageSetup = {
      ...sheet.pageSetup,
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
    };
  });
};
