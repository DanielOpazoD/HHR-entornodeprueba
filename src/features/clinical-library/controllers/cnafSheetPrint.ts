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
const CRITERIA = ['FR', 'UMA', 'Amplitud respiratoria', 'Estado general'];
const CABRINI = [
  ['1', '<20', 'No', 'Normal', 'Relajado'],
  ['2', '20–30', '+', '↑', 'Incómodo'],
  ['3', '31–40', '++', '↑ ↑', 'Muy ansioso'],
  ['4', '>40', '', '', ''],
];

const STYLES = `
.identity { display: grid; grid-template-columns: minmax(0, 1fr) 43mm 36mm; margin-bottom: 2.5mm; }
.field { padding: 2mm 2mm 1mm 0; min-height: 13.3mm; border-bottom: .25mm solid currentColor; }
.diagnosis { grid-column: span 2; }
.value { font-size: 10.5pt; }
.long { font-size: 8.5pt; line-height: 1.12; }
.controls th { width: 30mm; padding: 0 1.5mm; text-align: left; font-size: 9pt; }
.controls th div { display: flex; align-items: baseline; justify-content: space-between; }
.controls small { font-weight: normal; font-size: 7.5pt; }
.controls td { height: 8.55mm; }
.controls.compact td { height: 7.35mm; }
.controls.expanded td { height: 13mm; }
.controls.expanded.compact td { height: 11.75mm; }
.controls th { border-right: .5mm solid currentColor; }
.controls tr:nth-child(3), .controls tr:nth-child(5), .controls tr:nth-child(10),
.controls tr:nth-child(12) { border-top: .42mm solid currentColor; }
.reference { margin: 3.2mm 0 1.6mm; display: flex; align-items: baseline; gap: 2mm; }
.reference span { font-size: 8pt; }
.reference b { margin-left: auto; font-size: 8pt; }
.cabrini { font-size: 9pt; text-align: center; }
.cabrini td, .cabrini th { height: 7.1mm; }
.cabrini thead th { border-bottom: .45mm solid currentColor; }
.cabrini th:first-child { width: 20mm; }
.cabrini th:nth-child(2), .cabrini th:nth-child(3) { width: 32mm; }
.cabrini label { display: flex; align-items: center; gap: 2.5mm; padding-left: 16%; cursor: pointer; }
.cabrini input { appearance: none; margin: 0; width: 3.6mm; height: 3.6mm; border: .25mm solid black;
  border-radius: .4mm; background: white; cursor: pointer; }
.cabrini input:checked::before { display: block; content: ''; width: 1.2mm; height: 2.3mm;
  margin: -.1mm auto 0; border: solid black; border-width: 0 .5mm .5mm 0; transform: rotate(45deg); }
.rox { margin-top: 3mm; font-size: 8.5pt; }
.formula { display: flex; align-items: baseline; gap: 2mm; font-size: 9pt; }
.formula span { margin-left: auto; font-size: 8pt; }
.risk { display: flex; align-items: center; justify-content: space-between; margin: 1.7mm 0;
  border-block: .3mm solid currentColor; padding: 1.6mm 0; }
.risk b { font-size: 9pt; }
.rox p { margin: 1mm 0 0; }
.rox cite { font-style: normal; font-size: 7.5pt; }
`;

const field = (label: string, text: string, maxShort: number, className = '') =>
  `<div class="field ${className}"><span class="label">${label}</span>
    <div class="value${text.length > maxShort ? ' long' : ''}">${escapeHtml(text)}</div></div>`;

export const buildCnafSheet = (
  { name, rut, age, diagnosis }: CnafPatient,
  includeReference = true
): string => {
  const rows = PARAMETERS.map(
    ([label, unit]) => `<tr><th scope="row"><div>${label}<small>${unit}</small></div></th>
      ${'<td></td>'.repeat(CONTROL_COUNT)}</tr>`
  ).join('');
  const scores = CABRINI.map(
    ([points, ...items]) =>
      `<tr><th scope="row">${points}</th>${items
        .map((item, column) =>
          item
            ? `<td><label><input type="checkbox" name="criterion-${column}" value="${points}" aria-label="${CRITERIA[column]} · ${points} ${points === '1' ? 'punto' : 'puntos'}">${escapeHtml(item)}</label></td>`
            : '<td></td>'
        )
        .join('')}</tr>`
  ).join('');
  const ageText = /^\d+$/.test(age) ? `${age} ${age === '1' ? 'año' : 'años'}` : age;

  const reference = `<div class="reference"><h2>Cabrini Respiratory Strain Score</h2>
        <span>Versión de la planilla HHR</span><b>Hora &nbsp; ____ : ____</b></div>
      <table class="cabrini" aria-label="Cabrini Respiratory Strain Score">
        <thead><tr><th>Puntos</th>${CRITERIA.map(label => `<th>${label}</th>`).join('')}</tr></thead>
        <tbody>${scores}</tbody>
      </table>
      <section class="rox">
        <div class="formula"><h2>Índice ROX</h2> (SpO₂ × 100) / (FiO₂ × FR)
          <span>SpO₂ y FiO₂ en porcentaje · FR en respiraciones por minuto</span></div>
        <div class="risk">
          <strong>Alto riesgo de IOT según horas desde el inicio de CNAF</strong>
          <b>2 h &nbsp; ROX &lt; 2,85</b><b>6 h &nbsp; ROX &lt; 3,47</b><b>12 h &nbsp; ROX &lt; 3,85</b>
        </div>
        <p>En adultos con neumonía e insuficiencia respiratoria hipoxémica, un ROX ≥ 4,88 a las 2, 6 o 12 h se asoció con menor riesgo de IOT. Interpretar la tendencia junto con la evaluación clínica.</p>
        <p><cite>Roca O et al. Am J Respir Crit Care Med. 2019;199(11):1368–1376. doi:10.1164/rccm.201803-0589OC</cite></p>
      </section>`;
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
      <table class="controls${includeReference ? '' : ' expanded'}${diagnosis.length > 190 || name.length > 80 ? ' compact' : ''}" aria-label="Registro de controles"><tbody>${rows}</tbody></table>
      ${includeReference ? reference : ''}
    </main>`,
  });
};
