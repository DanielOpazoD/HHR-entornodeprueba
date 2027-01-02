import {
  VITALS_HISTORY_COLUMNS,
  type VitalsHistoryRow,
} from '@/features/census/controllers/vitalSignsView';
import { summarizeVitals } from '@/features/census/controllers/vitalsHistoryPeriod';
import {
  showVital,
  showVitalMean,
  showVitalRange,
  VITAL_SIGNS,
  vitalMark,
} from '@/features/census/controllers/vitalsDisplay';
import { buildPrintableHtml, escapeHtml } from '@/shared/printing/printableHtml';
import { formatClinicalDayMonthYearClock } from '@/utils/clinicalTimeZone';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';

const STYLES = `
  @page { size: letter landscape; margin: 12mm; }
  * { box-sizing: border-box; }
  body { font: 10pt Arial, Helvetica, sans-serif; color: #0f172a; margin: 0; }
  header { border-bottom: 1.5pt solid #0f172a; padding-bottom: 5pt; margin-bottom: 8pt; }
  h1 { font-size: 14pt; margin: 0 0 3pt; }
  p { margin: 0; }
  table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
  thead { display: table-header-group; }
  th, td { border-bottom: .5pt solid #cbd5e1; padding: 2.5pt 4pt; text-align: center; white-space: nowrap; }
  th:first-child, .obs { text-align: left; }
  td.obs { width: 40%; white-space: pre-wrap; overflow-wrap: anywhere; }
  tr { break-inside: avoid; }
  .day th { background: #eef2f6; text-align: left; }
  small { display: block; font-weight: 400; }
  footer { margin-top: 8pt; font-size: 8.5pt; color: #475569; }
`;

export interface VitalsPrintInput {
  patientName: string;
  rut?: string;
  age?: string;
  /** Period as the window names it. */
  period: string;
  /** Controls of the period, newest first. */
  rows: readonly VitalsHistoryRow[];
  colorsVisible: boolean;
  printedAt?: Date;
}

const identityLine = ({
  patientName,
  rut,
  age,
}: Pick<VitalsPrintInput, 'patientName' | 'rut' | 'age'>): string =>
  [patientName.trim(), rut && `RUN ${rut}`, age && `Edad ${age}`]
    .filter((value): value is string => Boolean(value))
    .map(escapeHtml)
    .join(' · ');

/** Every control of the period with its average and range; altered values carry ▲ or ▼. */
export const buildVitalsPrintHtml = ({
  patientName,
  rut,
  age,
  period,
  rows,
  colorsVisible,
  printedAt = new Date(),
}: VitalsPrintInput): string => {
  const columns = VITALS_HISTORY_COLUMNS.filter(({ key }) => rows.some(row => row.cells[key]));
  const identity = identityLine({ patientName, rut, age });
  const summary = columns
    .map(({ key }) => {
      const measure = VITAL_SIGNS.find(sign => sign.key === key)?.measure;
      const values = measure && summarizeVitals(rows, measure);
      if (!values) return '<td>·</td>';
      const diastolic = key === 'pa' ? summarizeVitals(rows, 'diastolic') : null;
      return `<td><b>${showVitalMean(measure, values)}${
        diastolic ? `/${showVitalMean('diastolic', diastolic)}` : ''
      }</b><small>${showVitalRange(values)}${key === 'pa' ? ' (PAS)' : ''}</small></td>`;
    })
    .join('');
  const body = [...new Set(rows.map(row => row.recordedDate))]
    .map(
      day =>
        `<tr class="day"><th colspan="${columns.length + 2}">${escapeHtml(formatDateDDMMYYYY(day))}</th></tr>${rows
          .filter(row => row.recordedDate === day)
          .map(
            row =>
              `<tr><th>${escapeHtml(row.time || 'Sin hora')}</th>${columns
                .map(({ key }) => {
                  const cell = row.cells[key];
                  if (!cell) return '<td>·</td>';
                  const mark = colorsVisible ? vitalMark(cell) : '';
                  const value = `${mark}${escapeHtml(showVital(cell.value))}`;
                  return `<td>${mark ? `<b>${value}</b>` : value}</td>`;
                })
                .join('')}<td class="obs">${escapeHtml(row.observations ?? '')}</td></tr>`
          )
          .join('')}`
    )
    .join('');
  return buildPrintableHtml({
    title: 'Signos vitales',
    styles: STYLES,
    body: `<header><h1>Signos vitales</h1><p>${identity}</p><p>${escapeHtml(period)} · ${rows.length} ${rows.length === 1 ? 'control' : 'controles'}</p></header>
<table><thead><tr><th>Hora</th>${columns.map(column => `<th>${column.label}</th>`).join('')}<th class="obs">Observaciones</th></tr></thead>
<tbody><tr><th>Promedio<small>mín–máx</small></th>${summary}<td></td></tr>${body}</tbody></table>
<footer>Hospital Hanga Roa · Copia de lo registrado en Eloísa; no reemplaza la ficha clínica. Impreso ${formatClinicalDayMonthYearClock(printedAt)}.${
      colorsVisible ? ' ▲ sobre rango · ▼ bajo rango para la edad.' : ''
    }</footer>`,
  });
};

interface FluidBalancePrintInput extends Pick<
  VitalsPrintInput,
  'patientName' | 'rut' | 'age' | 'period' | 'printedAt'
> {
  /** What the third column and the last total hold: a balance, or intakes minus diuresis. */
  netLabel: string;
  totals: ReadonlyArray<{ label: string; value: string }>;
  rows: ReadonlyArray<{ name: string; values: readonly string[] }>;
  groups: ReadonlyArray<{ title: string; items: readonly string[] }>;
  notes: readonly string[];
}

/** The balance as the window shows it: totals, every stretch and the volume of each kind. */
export const buildFluidBalancePrintHtml = ({
  period,
  netLabel,
  totals,
  rows,
  groups,
  notes,
  printedAt = new Date(),
  ...patient
}: FluidBalancePrintInput): string => {
  const cells = (values: readonly string[]) =>
    values.map(value => `<td>${escapeHtml(value)}</td>`).join('');
  return buildPrintableHtml({
    title: 'Balance hídrico',
    styles: `${STYLES.replace('letter landscape', 'letter portrait')} .kinds { margin-top: 6pt; }`,
    body: `<header><h1>Balance hídrico</h1><p>${identityLine(patient)}</p><p>${escapeHtml(period)} · volúmenes en ml</p>
<p><b>${totals.map(total => escapeHtml(`${total.label} ${total.value}`)).join(' · ')}</b></p></header>
<table><thead><tr><th>Tramo</th><th>Ingresos</th><th>Egresos</th><th>${escapeHtml(netLabel)}</th><th>Acumulado</th></tr></thead>
<tbody>${rows.map(row => `<tr><th>${escapeHtml(row.name)}</th>${cells(row.values)}</tr>`).join('')}</tbody></table>
${groups.map(group => `<p class="kinds"><b>${escapeHtml(group.title)}:</b> ${escapeHtml(group.items.join(' · '))}</p>`).join('')}
${notes.map(note => `<p class="kinds">${escapeHtml(note)}</p>`).join('')}
<footer>Hospital Hanga Roa · Copia de lo registrado en Eloísa; no reemplaza la ficha clínica. Impreso ${formatClinicalDayMonthYearClock(printedAt)}. — sin registro.</footer>`,
  });
};
