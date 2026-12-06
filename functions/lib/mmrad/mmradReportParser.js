const REPORT_STOP_PATTERNS = [
  /^SALUDA ATENTAMENTE$/i,
  /^IMPRIMIR$/i,
  /^SAVE PDF$/i,
  /^VAR\s+/i,
  /^FUNCTION\s+/i,
  /^HTML2CANVAS/i,
  /^WINDOW\.OPEN/i,
  /^DOC\./i,
  /^\}$/i,
];

const SPANISH_HTML_ENTITIES = {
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
  deg: '°',
  ordm: 'º',
  ordf: 'ª',
  iquest: '¿',
  iexcl: '¡',
};

const stripAccents = value =>
  String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

const decodeHtmlEntities = text =>
  String(text || '')
    .replace(/&#(\d+);/g, (full, dec) => {
      const cp = Number(dec);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    })
    .replace(/&#x([0-9a-f]+);/gi, (full, hex) => {
      const cp = parseInt(hex, 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    })
    .replace(/&([a-zA-Z]+);/g, (full, name) =>
      Object.prototype.hasOwnProperty.call(SPANISH_HTML_ENTITIES, name)
        ? SPANISH_HTML_ENTITIES[name]
        : full
    )
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"');

const normalizeWhitespace = value =>
  decodeHtmlEntities(
    String(value || '')
      .replace(/<script[\s\S]*?<\/script>/gi, '\n')
      .replace(/<style[\s\S]*?<\/style>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

const REPORT_SECTION_LABELS = new Set([
  'TECNICA',
  'ANTECEDENTES CLINICOS',
  'HALLAZGOS',
  'IMPRESION',
  'CONCLUSION',
  'CONCLUSIONES',
]);

const findReportTitle = lines => {
  for (const candidate of lines.slice(0, 6)) {
    const upper = stripAccents(candidate).replace(/:$/, '').trim().toUpperCase();
    if (REPORT_SECTION_LABELS.has(upper)) break;
    if (upper.includes('TOMOGRAF') || upper.includes('ESCANER') || /^TC[\s_]|^TAC\s/.test(upper)) {
      return candidate;
    }
  }
  return null;
};

const parseMMRADReportSections = html => {
  const normalized = normalizeWhitespace(html);
  if (!normalized) return null;
  const lines = normalized
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  const sections = new Map();
  let current = null;
  for (const line of lines) {
    const rawKey = stripAccents(line).replace(/:$/, '').trim().toUpperCase();
    if (REPORT_SECTION_LABELS.has(rawKey)) {
      const canonical = rawKey === 'CONCLUSION' || rawKey === 'CONCLUSIONES' ? 'IMPRESION' : rawKey;
      current = canonical;
      if (!sections.has(canonical)) sections.set(canonical, []);
      continue;
    }
    if (current) {
      if (REPORT_STOP_PATTERNS.some(pattern => pattern.test(line))) {
        current = null;
        continue;
      }
      sections.get(current)?.push(line);
    }
  }
  const title = findReportTitle(lines);
  const technique = sections.get('TECNICA')?.join('\n') || null;
  const antecedentesClinicos = sections.get('ANTECEDENTES CLINICOS')?.join('\n') || null;
  const findings = sections.get('HALLAZGOS')?.join('\n') || null;
  const impression = sections.get('IMPRESION')?.join('\n') || null;
  if (!title && !findings && !impression) return null;
  return { title, technique, antecedentesClinicos, findings, impression };
};

/**
 * Hospital Hanga Roa RIS policy: only CT scans (`CT` / `TC` / `TAC`) carry radiology reports.
 * Plain radiographs (`CR`, `DX`), mammograms (`MG`), ultrasounds (`US`), etc. must never
 * expose report or PDF actions even when viewer anchors contain `informehtml`.
 */
const isReportedCtModality = (mod, examName = '') => {
  const modality = stripAccents(mod).trim().toUpperCase();
  if (modality) return modality === 'CT' || modality === 'TC' || modality === 'TAC';
  const upperName = stripAccents(examName).trim().toUpperCase();
  return /\b(?:TOMOGRAF(?:IA)?|TAC|TC)\b|^TC_/.test(upperName);
};

module.exports = {
  decodeHtmlEntities,
  isReportedCtModality,
  parseMMRADReportSections,
  stripAccents,
};
