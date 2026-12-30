import type { ClinicalPanelEntry } from '@/features/rayen-import/clinical-panel';
import { formatAge } from '@/utils/ageDisplayUtils';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';
import {
  formatDateDDMMYYYY,
  formatDateTimeCL,
  readClinicalTimestamp,
} from '@/utils/dateDisplayUtils';
import { escapeHtml } from '@/utils/htmlEscape';
import { formatRut } from '@/utils/rutUtils';

export interface PrintableMedicalEvolutionPatient {
  bedId: string;
  patientName: string;
  patientRun?: string;
  patientDocumentType?: 'RUT' | 'Pasaporte';
  patientAge?: string;
  admissionDate?: string;
  diagnosis?: string;
}

/** Only active medical evolutions expose the individual print action. */
export const isPrintableMedicalEvolution = (entry: ClinicalPanelEntry): boolean =>
  entry.kind === 'evolution' && entry.profession === 'medical' && !entry.crossedOut;

const STYLE = `
  @page { size: letter; margin: 16mm 14mm; }
  * { box-sizing: border-box; }
  body { font-family: Arial, Helvetica, sans-serif; color: #0f172a; font-size: 11pt; margin: 0; }
  header { border-bottom: 1.5pt solid #0f172a; padding-bottom: 6pt; margin-bottom: 10pt; }
  .hospital { font-size: 9pt; color: #475569; text-transform: uppercase; letter-spacing: .04em; }
  h1 { font-size: 15pt; margin: 2pt 0 0; }
  dl { display: grid; grid-template-columns: max-content 1fr max-content 1fr; gap: 3pt 10pt; margin: 0 0 10pt; font-size: 10pt; }
  dt { color: #475569; }
  dt.full { grid-column: 1; }
  dd { margin: 0; font-weight: 600; }
  dd.full { grid-column: 2 / -1; }
  .meta { display: flex; justify-content: space-between; align-items: baseline; gap: 12pt; border-top: .75pt solid #cbd5e1; border-bottom: .75pt solid #cbd5e1; padding: 6pt 0; margin: 10pt 0 12pt; font-size: 10pt; }
  .author { font-weight: 600; color: #0f172a; }
  .role { color: #475569; font-weight: 400; }
  .date { color: #334155; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .body p { margin: 0 0 8pt; line-height: 1.55; white-space: pre-wrap; word-break: break-word; orphans: 3; widows: 3; }
  .body p:last-child { margin-bottom: 0; }
  footer { margin-top: 16pt; padding-top: 6pt; border-top: .5pt solid #cbd5e1; font-size: 8.5pt; color: #475569; }
`;

const formatPatientIdentifier = (
  run?: string,
  documentType: 'RUT' | 'Pasaporte' = 'RUT'
): { label: string; value: string } => {
  const trimmed = run?.trim() ?? '';
  if (!trimmed || trimmed === '-') {
    return { label: documentType, value: '—' };
  }
  if (documentType === 'RUT' && /^[\d.]+-?[\dkK]$/.test(trimmed)) {
    return { label: 'RUT', value: formatRut(trimmed) };
  }
  return { label: documentType, value: trimmed };
};

const formatEvolutionStamp = (raw: string): { dateLabel: string; display: string } => {
  const stamp = readClinicalTimestamp(raw);
  if (stamp) {
    const dateLabel = formatDateDDMMYYYY(stamp.iso);
    return { dateLabel, display: `${dateLabel} ${stamp.hhmm}` };
  }
  const fallback = formatDateTimeCL(raw);
  return { dateLabel: fallback || '', display: fallback || 'Sin fecha' };
};

/**
 * Single medical evolution as a clean printable page. It is a copy of what Ficha Médico shows;
 * the official clinical record remains in Eloísa.
 */
export const buildMedicalEvolutionPrintHtml = ({
  patient,
  entry,
  printedAt,
}: {
  patient: PrintableMedicalEvolutionPatient;
  entry: ClinicalPanelEntry;
  printedAt: Date;
}): string => {
  const printed = calendarStampInClinicalTimeZone(printedAt);
  const identifier = formatPatientIdentifier(patient.patientRun, patient.patientDocumentType);
  const evolutionStamp = formatEvolutionStamp(entry.publishedAt);
  const diagnosis = patient.diagnosis?.trim() ?? '';
  const authorName = entry.author?.trim() || entry.role?.trim() || 'Sin autor';
  const roleSuffix =
    entry.author?.trim() && entry.role?.trim()
      ? ` <span class="role">· ${escapeHtml(entry.role.trim())}</span>`
      : '';
  const field = (label: string, value: string, fullWidth = false): string =>
    `<dt${fullWidth ? ' class="full"' : ''}>${escapeHtml(label)}</dt><dd${
      fullWidth ? ' class="full"' : ''
    }>${escapeHtml(value || '—')}</dd>`;

  const paragraphs = entry.text
    .split(/\r?\n\s*\r?\n/)
    .map(paragraph => `<p>${escapeHtml(paragraph)}</p>`)
    .join('');

  const pageTitle = evolutionStamp.dateLabel
    ? `Evolución médica ${evolutionStamp.dateLabel}`
    : 'Evolución médica';

  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${escapeHtml(
    pageTitle
  )}</title><style>${STYLE}</style></head><body>
<header><div class="hospital">Hospital Hanga Roa · Servicio de Hospitalizados</div><h1>Evolución médica</h1></header>
<dl>${field('Paciente', patient.patientName.trim())}${field(identifier.label, identifier.value)}${field(
    'Edad',
    formatAge(patient.patientAge)
  )}${field('Cama', patient.bedId.trim())}${field(
    'Ingreso',
    patient.admissionDate ? formatDateDDMMYYYY(patient.admissionDate) : ''
  )}${diagnosis ? field('Diagnóstico', diagnosis, true) : ''}</dl>
<section class="meta"><div><span class="author">${escapeHtml(authorName)}</span>${roleSuffix}</div><div class="date">${escapeHtml(
    evolutionStamp.display
  )}</div></section>
<main class="body">${paragraphs}</main>
<footer>Copia de la evolución médica registrada en Eloísa · Ficha Médico, impresa desde HHR el ${escapeHtml(
    formatDateDDMMYYYY(printed.iso)
  )} a las ${escapeHtml(printed.hhmm)} (hora de Rapa Nui). El registro oficial está en Eloísa.</footer>
</body></html>`;
};
