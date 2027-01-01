import { escapeHtml } from '@/utils/htmlEscape';
import { nursingSheetHtml, sheetHeader } from '@/shared/printing/nursingSheet';

export const CNAF_TITLE = 'Cánula nasal de alto flujo';
export interface CnafPatient {
  name: string;
  rut: string;
  age: string;
  diagnosis: string;
}

const CONTROL_COUNT = 13;
const PARAMETERS = [
  ['Fecha', 'dd/mm'],
  ['Hora', 'hh:mm'],
  ['Flujo', 'L/min'],
  ['FiO₂', '%'],
  ['T°', '°C'],
  ['PA', 'mmHg'],
  ['SpO₂', '%'],
  ['FC', 'lpm'],
  ['FR', 'rpm'],
  ['GCS', ''],
  ['UMA', ''],
  ['Índice ROX', ''],
  ['CABS', ''],
  ['PaFi', ''],
  ['Grad. A-a', 'mmHg'],
];

// The local sheet uses a 1-based reference. Do not compute a score or infer a treatment.
const CABRINI = [
  ['1', '<20', 'No', 'Normal', 'Relajado'],
  ['2', '20–30', '+', '↑', 'Incómodo'],
  ['3', '31–40', '++', '↑ ↑', 'Muy ansioso'],
  ['4', '>40', '', '', ''],
];

const STYLES = `
.identity { display: grid; grid-template-columns: minmax(0, 1fr) 43mm 36mm; margin-bottom: 3.5mm; }
.field { padding: 2mm 2mm 1mm 0; min-height: 13.8mm; border-bottom: .25mm solid #8096a3; }
.diagnosis { grid-column: span 2; }
.value { font-size: 10.5pt; }
.long { font-size: 8.5pt; line-height: 1.12; }
.controls th { width: 30mm; padding: 0 1.5mm; text-align: left; font-size: 9pt; }
.controls th div { display: flex; align-items: baseline; justify-content: space-between; }
.controls small { font-weight: normal; color: #405462; font-size: 7.5pt; }
.controls td { height: 9.85mm; }
.compact td { height: 8.3mm; }
.controls tr:nth-child(3), .controls tr:nth-child(5), .controls tr:nth-child(10),
.controls tr:nth-child(12) { border-top: .42mm solid #4d727b; }
.controls tr:nth-child(-n+2) td { background: #f5f8fa; }
.reference { margin: 4mm 0 1.6mm; display: flex; align-items: baseline; gap: 2mm; }
.reference span { color: #475e6c; font-size: 8.5pt; }
.cabrini { font-size: 9pt; text-align: center; }
.cabrini td, .cabrini th { height: 7.1mm; }
.cabrini th:first-child { width: 22mm; }
.cabrini th:nth-child(2), .cabrini th:nth-child(3) { width: 31mm; }
.cabrini tbody th { background: #f1f6f6; }
.rox { margin: 3.5mm 0 0; display: flex; align-items: baseline; gap: 3mm; font-size: 9pt; }
.rox b { color: #145957; }
.rox span { margin-left: auto; font-size: 8pt; color: #425869; }
`;

const field = (label: string, text: string, maxShort: number, className = '') =>
  `<div class="field ${className}"><span class="label">${label}</span>
    <div class="value${text.length > maxShort ? ' long' : ''}">${escapeHtml(text)}</div></div>`;

export const buildCnafSheet = ({ name, rut, age, diagnosis }: CnafPatient): string => {
  const rows = PARAMETERS.map(
    ([label, unit]) => `<tr><th scope="row"><div>${label}<small>${unit}</small></div></th>
      ${'<td></td>'.repeat(CONTROL_COUNT)}</tr>`
  ).join('');
  const scores = CABRINI.map(
    ([points, ...items]) =>
      `<tr><th scope="row">${points}</th>${items.map(item => `<td>${escapeHtml(item)}</td>`).join('')}</tr>`
  ).join('');
  const ageText = /^\d+$/.test(age) ? `${age} ${age === '1' ? 'año' : 'años'}` : age;

  return nursingSheetHtml({
    title: 'CNAF · Hospital Hanga Roa',
    styles: STYLES,
    body: `<main class="sheet">
      ${sheetHeader(CNAF_TITLE, 'CNAF')}
      <div class="identity">
        ${field('Nombre y apellidos', name, 46)}
        ${field('RUT', rut, 14)}
        ${field('Edad', ageText, 12)}
        ${field('Diagnóstico', diagnosis, 70, 'diagnosis')}
        ${field('Hora de conexión', '', 0)}
      </div>
      <table class="controls${diagnosis.length > 190 || name.length > 80 ? ' compact' : ''}" aria-label="Registro de controles"><tbody>${rows}</tbody></table>
      <div class="reference"><h2>Cabrini Respiratory Strain Score</h2><span>Versión de la planilla HHR</span></div>
      <table class="cabrini" aria-label="Cabrini Respiratory Strain Score">
        <thead><tr><th>Puntos</th><th>FR</th><th>UMA</th><th>Amplitud respiratoria</th><th>Estado general</th></tr></thead>
        <tbody>${scores}</tbody>
      </table>
      <p class="rox"><b>Índice ROX</b> (SpO₂ × 100) / (FiO₂ × FR)
        <span>SpO₂ y FiO₂ en porcentaje · FR en respiraciones por minuto</span></p>
    </main>`,
  });
};
