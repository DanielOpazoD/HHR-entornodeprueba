import type { ClinicalDocumentRecord } from '@/domain/clinical-documents/entities';

export const createClinicalDocumentHash = (value: string): string => {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash << 5) - hash + value.charCodeAt(index);
    hash |= 0;
  }
  return `h${Math.abs(hash)}`;
};

const NAMED_HTML_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  aacute: 'á',
  eacute: 'é',
  iacute: 'í',
  oacute: 'ó',
  uacute: 'ú',
  ntilde: 'ñ',
  uuml: 'ü',
  Aacute: 'Á',
  Eacute: 'É',
  Iacute: 'Í',
  Oacute: 'Ó',
  Uacute: 'Ú',
  Ntilde: 'Ñ',
  Uuml: 'Ü',
  iexcl: '¡',
  iquest: '¿',
  deg: '°',
  plusmn: '±',
  le: '≤',
  ge: '≥',
  times: '×',
  micro: 'µ',
  mu: 'μ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
};

const decodeHtmlEntities = (value: string): string =>
  value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, token: string) => {
    if (token.startsWith('#x') || token.startsWith('#X')) {
      const codePoint = Number.parseInt(token.slice(2), 16);
      return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : match;
    }
    if (token.startsWith('#')) {
      const codePoint = Number.parseInt(token.slice(1), 10);
      return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : match;
    }
    return NAMED_HTML_ENTITIES[token] ?? NAMED_HTML_ENTITIES[token.toLowerCase()] ?? match;
  });

const stripTags = (value: string): string =>
  decodeHtmlEntities(
    value
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|blockquote|li)>/gi, '\n')
      .replace(/<li>/gi, '• ')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/\n{3,}/g, '\n\n')
    .trim();

export const stripClinicalDocumentHtmlToText = (value: string): string => {
  if (!value.trim()) {
    return '';
  }

  return stripTags(value);
};

export const renderClinicalDocument = (
  record: Pick<
    ClinicalDocumentRecord,
    | 'title'
    | 'patientInfoTitle'
    | 'patientFields'
    | 'sections'
    | 'footerMedicoLabel'
    | 'footerEspecialidadLabel'
    | 'medico'
    | 'especialidad'
  >,
  stripHtml = stripClinicalDocumentHtmlToText
) => {
  const patientBlock = record.patientFields
    .filter(field => field.visible !== false)
    .map(field => `${field.label}: ${field.value || '—'}`)
    .join('\n');
  const sectionsBlock = record.sections
    .filter(section => section.visible !== false)
    .map(
      section => `${section.title}\n${stripHtml(section.content) || 'Sin contenido registrado.'}`
    )
    .join('\n\n');

  const renderedText = [
    record.title,
    record.patientInfoTitle || 'Información del Paciente',
    patientBlock,
    sectionsBlock,
    `${record.footerMedicoLabel || 'Médico'}: ${record.medico || '—'}`,
    `${record.footerEspecialidadLabel || 'Especialidad'}: ${record.especialidad || '—'}`,
  ]
    .filter(Boolean)
    .join('\n\n')
    .trim();
  return { renderedText, integrityHash: createClinicalDocumentHash(renderedText) };
};
