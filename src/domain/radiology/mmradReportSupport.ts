export interface MMRADReportSections {
  title: string | null;
  technique: string | null;
  antecedentesClinicos: string | null;
  findings: string | null;
  impression: string | null;
}

interface MMRADClipboardPayload extends Pick<
  MMRADReportSections,
  'title' | 'findings' | 'impression'
> {
  examName?: string | null;
  examDate?: string | null;
}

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

const SPANISH_HTML_ENTITIES: Record<string, string> = {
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

const stripAccents = (value: string): string =>
  value.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

const decodeHtmlEntities = (value: string): string =>
  value
    .replace(/&#(\d+);/g, (full, dec: string) => {
      const cp = Number(dec);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    })
    .replace(/&#x([0-9a-f]+);/gi, (full, hex: string) => {
      const cp = parseInt(hex, 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    })
    .replace(/&([a-zA-Z]+);/g, (full, name: string) => SPANISH_HTML_ENTITIES[name] ?? full)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"');

const normalizeWhitespace = (value: string): string =>
  decodeHtmlEntities(
    value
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

const findTitle = (lines: string[]): string | null => {
  for (const candidate of lines.slice(0, 6)) {
    const upper = stripAccents(candidate).replace(/:$/, '').trim().toUpperCase();
    if (REPORT_SECTION_LABELS.has(upper)) break;
    if (upper.includes('TOMOGRAF') || upper.includes('ESCANER') || /^TC[\s_]|^TAC\s/.test(upper)) {
      return candidate;
    }
  }
  return null;
};

const shouldStopReportSection = (line: string): boolean =>
  REPORT_STOP_PATTERNS.some(pattern => pattern.test(line));

export const parseMMRADReportSections = (html: string): MMRADReportSections | null => {
  const normalized = normalizeWhitespace(html);
  if (!normalized) return null;

  const lines = normalized
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  const sections = new Map<string, string[]>();
  let currentSection: string | null = null;

  for (const line of lines) {
    const rawKey = stripAccents(line).replace(/:$/, '').trim().toUpperCase();
    if (REPORT_SECTION_LABELS.has(rawKey)) {
      const canonical = rawKey === 'CONCLUSION' || rawKey === 'CONCLUSIONES' ? 'IMPRESION' : rawKey;
      currentSection = canonical;
      if (!sections.has(canonical)) {
        sections.set(canonical, []);
      }
      continue;
    }

    if (currentSection) {
      if (shouldStopReportSection(line)) {
        currentSection = null;
        continue;
      }
      sections.get(currentSection)?.push(line);
    }
  }

  const title = findTitle(lines);
  const technique = sections.get('TECNICA')?.join('\n') || null;
  const antecedentesClinicos = sections.get('ANTECEDENTES CLINICOS')?.join('\n') || null;
  const findings = sections.get('HALLAZGOS')?.join('\n') || null;
  const impression = sections.get('IMPRESION')?.join('\n') || null;

  if (!title && !findings && !impression) {
    return null;
  }

  return {
    title,
    technique,
    antecedentesClinicos,
    findings,
    impression,
  };
};

const toTitleCase = (value: string): string =>
  value.replace(/\S+/g, token => {
    const lower = token.toLocaleLowerCase('es-CL');
    return lower.charAt(0).toLocaleUpperCase('es-CL') + lower.slice(1);
  });

const formatMmradExamLabel = (
  examName?: string | null,
  reportTitle?: string | null
): string | null => {
  const source = (reportTitle || examName || '').replace(/\s+/g, ' ').trim();
  if (!source) return null;

  const lower = source.toLocaleLowerCase('es-CL');
  const tomografiaBody = lower.replace(
    /^tomograf(?:ia|ía)(?:\s+computada)?(?:\s+simple)?(?:\s+de)?\s+/i,
    ''
  );
  if (tomografiaBody !== lower && tomografiaBody.trim()) {
    return `TAC de ${toTitleCase(tomografiaBody.trim())}`;
  }

  const tcBody = lower.replace(/^(?:tc|tac)(?:[\s_]+de)?[\s_]+/i, '');
  if (tcBody !== lower && tcBody.trim()) {
    return `TAC de ${toTitleCase(tcBody.trim())}`;
  }

  return toTitleCase(source);
};

const formatMmradExamDate = (examDate?: string | null): string | null => {
  if (!examDate) return null;
  const match = examDate.match(/(\d{2})[/.-](\d{2})[/.-](\d{4})/);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
};

export const buildMMRADReportClipboardText = ({
  examName,
  examDate,
  title,
  findings,
  impression,
}: MMRADClipboardPayload): string | null => {
  const toContinuousParagraph = (value: string): string => value.replace(/\s*\n\s*/g, ' ').trim();
  const examLabel = formatMmradExamLabel(examName, title);
  const formattedDate = formatMmradExamDate(examDate);

  const sections = [
    examLabel ? `${examLabel}${formattedDate ? ` (${formattedDate})` : ''}.` : null,
    findings ? `Hallazgos: ${toContinuousParagraph(findings)}` : null,
    impression ? `Impresión: ${toContinuousParagraph(impression)}` : null,
  ].filter(Boolean);

  return sections.length > 0 ? sections.join('\n\n') : null;
};

const BLOCKED_RECEIPT_CONTENT_TAGS =
  'script|noscript|iframe|object|embed|applet|svg|math|template|form';
const BLOCKED_RECEIPT_VOID_TAGS = 'meta|base|link|iframe|object|embed|applet|script|form';

const sanitizePortalReceiptFragment = (rawHtml: string): string =>
  rawHtml
    .replace(
      new RegExp(`<(${BLOCKED_RECEIPT_CONTENT_TAGS})\\b[^>]*>[\\s\\S]*?<\\/\\1\\s*>`, 'gi'),
      ''
    )
    .replace(new RegExp(`<\\/?(?:${BLOCKED_RECEIPT_VOID_TAGS})\\b[^>]*>`, 'gi'), '')
    .replace(/\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/gi, '')
    .replace(
      /\s+(href|src|action|formaction|xlink:href)\s*=\s*(?:"\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^']*'|[^\s"'=<>`]*(?:javascript|vbscript):[^\s"'=<>`]*)/gi,
      ''
    )
    .replace(
      /<div\b[^>]*>\s*<button\b[^>]*>\s*Imprimir(?:\s*\/\s*guardar\s*PDF)?\s*<\/button>\s*<\/div>/gi,
      ''
    )
    .replace(/<button\b[^>]*>\s*Imprimir(?:\s*\/\s*guardar\s*PDF)?\s*<\/button>/gi, '')
    .replace(
      /<input\b(?=[^>]*\btype=["']?(?:button|submit)["']?)(?=[^>]*\bvalue=["']?Imprimir["']?)[^>]*>/gi,
      ''
    );

export const buildMMRADPortalReceiptPrintHtml = (receiptHtml: string): string => {
  const sanitizedReceiptHtml = sanitizePortalReceiptFragment(receiptHtml);

  return `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta
      http-equiv="Content-Security-Policy"
      content="default-src 'none'; img-src data: https:; style-src 'unsafe-inline';"
    />
    <title>Comprobante Portal Web paciente</title>
    <style>
      @page { margin: 10mm; }
      body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #111827; background: #fff; }
      .mmrad-receipt-surface { padding: 0; }
      .mmrad-receipt-surface table { width: 100%; border-collapse: collapse; }
      @media print {
        button,
        input[type='button'],
        input[type='submit'] {
          display: none !important;
        }
        body { margin: 0 !important; }
      }
    </style>
  </head>
  <body>
    <main class="mmrad-receipt-surface">
      ${sanitizedReceiptHtml}
    </main>
  </body>
</html>`;
};
