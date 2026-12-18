import { GLYCEMIA_LOG_GOALS, GLYCEMIA_LOG_TITLE, type GlycemiaLog } from '../domain/glycemiaLog';
import { escapeHtml, type PrintableHtmlDocument } from '../services/printHtmlDocument';

const ROWS_PER_PAGE = 30;
const STYLES = `
@page { size: letter portrait; margin: 12mm; }
* { box-sizing: border-box; }
body { margin: 0; font: 10pt Arial, sans-serif; color: #172033; }
.sheet + .sheet { break-before: page; }
h1 { margin: 0 0 2mm; font-size: 16pt; }
.brand { margin: 0 0 3mm; color: #475569; font-size: 9pt; }
.identity { display: grid; grid-template-columns: 2fr 1fr; gap: 2mm 4mm; margin-bottom: 3mm; }
.field { min-height: 7mm; border-bottom: 1px solid #94a3b8; overflow-wrap: anywhere; }
.dose { grid-column: 1 / -1; white-space: pre-wrap; }
.goals { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1mm 4mm; margin: 0 0 3mm; font-size: 9pt; }
.goals strong { grid-column: 1 / -1; }
table { width: 100%; table-layout: fixed; border-collapse: collapse; font-size: 9pt; }
th, td { border: 1px solid #64748b; padding: 1mm; overflow-wrap: anywhere; }
th { background: #edf2f7; text-align: center; font-weight: 600; height: 10mm; }
td { height: 6mm; vertical-align: middle; text-align: center; white-space: pre-wrap; }
tr { break-inside: avoid; }
.date { width: 13%; }
.notes { width: 23%; }
td.notes { vertical-align: top; text-align: left; }
@media screen { .sheet { max-width: 192mm; margin: 12mm auto; } }
`;

export const buildGlycemiaLogDocument = (log: GlycemiaLog): PrintableHtmlDocument => {
  const columns = [{ id: 'date', label: 'Fecha' }, ...log.columns];
  const header = `<h1>${GLYCEMIA_LOG_TITLE}</h1><p class="brand">Hospital Hanga Roa · Hospitalizados</p>
    <div class="identity"><div class="field"><b>Nombre:</b> ${escapeHtml(log.patientName)}</div>
    <div class="field"><b>RUT:</b> ${escapeHtml(log.rut)}</div>
    <div class="field dose"><b>Dosis de insulinoterapia:</b> ${escapeHtml(log.insulinotherapy)}</div></div>`;
  const goals = log.showGoals
    ? `<div class="goals"><strong>Metas metabólicas</strong>${GLYCEMIA_LOG_GOALS.map(
        ({ id, label }) => `<div><b>${label}:</b> ${escapeHtml(log.goals[id] ?? '')}</div>`
      ).join('')}</div>`
    : '';
  const tableHeader = `<thead><tr>${columns
    .map(
      column => `<th${column.id === 'date' ? ' class="date"' : ''}>${escapeHtml(column.label)}</th>`
    )
    .join('')}<th class="notes">Notas</th></tr></thead>`;
  const pages = Array.from({ length: Math.ceil(log.rowCount / ROWS_PER_PAGE) }, (_, page) => {
    const start = page * ROWS_PER_PAGE;
    const count = Math.min(ROWS_PER_PAGE, log.rowCount - start);
    const rows = Array.from({ length: count }, (_, index) => {
      const reading = log.readings[start + index] ?? {};
      const cells = columns
        .map(column => `<td>${escapeHtml(reading[column.id] ?? '')}</td>`)
        .join('');
      const notes =
        index === 0
          ? `<td class="notes" rowspan="${count}">${page === 0 ? escapeHtml(log.notes) : ''}</td>`
          : '';
      return `<tr>${cells}${notes}</tr>`;
    }).join('');
    return `<section class="sheet">${header}${goals}<table>${tableHeader}<tbody>${rows}</tbody></table></section>`;
  });
  return { title: GLYCEMIA_LOG_TITLE, body: pages.join(''), styles: STYLES };
};
