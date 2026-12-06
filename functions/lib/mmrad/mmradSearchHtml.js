const { hospitalCalendarDay, isCalendarDay } = require('../hospitalCalendarDay');
const {
  MMRAD_BASE_URL,
  decodeResponseHtml,
  fetchWithHeaders,
  isLoggedInRisPage,
  normalizeMmradUrl,
  readResponseWithinLimit,
} = require('./mmradSession');

const MAX_MMRAD_PDF_BYTES = 15 * 1024 * 1024;
const PDF_HEADER_PROBE_BYTES = 1024;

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

class MmradDocumentUnavailable extends Error {
  constructor(message) {
    super(message);
    this.name = 'MmradDocumentUnavailable';
  }
}

const normalizeWhitespace = value =>
  String(value || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#039;/gi, "'")
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

const findReportTitle = normalized => {
  const firstLine = normalized
    .split('\n')
    .map(line => line.trim())
    .find(Boolean);
  if (!firstLine) return null;
  const upper = firstLine.toUpperCase();
  return upper.includes('TOMOGRAF') || upper.includes('ESCANER') ? firstLine : null;
};

const parseMMRADReportSections = html => {
  const normalized = normalizeWhitespace(html);
  if (!normalized) return null;
  const lines = normalized
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  const sections = new Map();
  const labels = new Set(['TECNICA', 'ANTECEDENTES CLINICOS', 'HALLAZGOS', 'IMPRESION']);
  let current = null;
  for (const line of lines) {
    const key = line.replace(/:$/, '').toUpperCase();
    if (labels.has(key)) {
      current = key;
      if (!sections.has(key)) sections.set(key, []);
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
  const title = findReportTitle(normalized);
  const technique = sections.get('TECNICA')?.join('\n') || null;
  const antecedentesClinicos = sections.get('ANTECEDENTES CLINICOS')?.join('\n') || null;
  const findings = sections.get('HALLAZGOS')?.join('\n') || null;
  const impression = sections.get('IMPRESION')?.join('\n') || null;
  if (!title && !findings && !impression) return null;
  return { title, technique, antecedentesClinicos, findings, impression };
};

const isoToRisDate = isoDate => {
  const [y, m, d] = isoDate.split('-');
  return `${d}/${m}/${y}`;
};

const decodeHtmlEntities = text =>
  String(text || '')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"');

const extractActionUrlFromFragment = fragment => {
  const windowOpen = fragment.match(/window\.open\(['"]([^'"]+)['"]/i);
  if (windowOpen?.[1]) return normalizeMmradUrl(windowOpen[1]);
  const href = fragment.match(/href=["']([^"']+)["']/i);
  if (href?.[1]) return normalizeMmradUrl(href[1]);
  return null;
};

const extractActionUrlByLabel = (rowHtml, label) => {
  const decoded = decodeHtmlEntities(rowHtml);
  const labelIndex = decoded.toLocaleLowerCase('es-CL').indexOf(label.toLocaleLowerCase('es-CL'));
  if (labelIndex < 0) return null;
  const anchorStart = decoded.lastIndexOf('<a', labelIndex);
  const anchorEnd = decoded.indexOf('</a>', labelIndex);
  if (anchorStart >= 0 && anchorEnd > labelIndex) {
    const anchorUrl = extractActionUrlFromFragment(decoded.slice(anchorStart, anchorEnd + 4));
    if (anchorUrl) return anchorUrl;
  }
  return extractActionUrlFromFragment(
    decoded.slice(Math.max(0, labelIndex - 700), labelIndex + 700)
  );
};

const parseExamRowsFromHTML = html => {
  const decoded = decodeHtmlEntities(html);
  const exams = [];
  const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch;
  while ((rowMatch = rowRegex.exec(decoded)) !== null) {
    const rowHtml = rowMatch[1];
    if (!rowHtml) continue;
    const tdRegex = /<td[^>]*>([\s\S]*?)<\/td>/gi;
    const tds = [];
    let tdMatch;
    while ((tdMatch = tdRegex.exec(rowHtml)) !== null) {
      tds.push(
        (tdMatch[1] ?? '')
          .replace(/<[^>]+>/g, '')
          .replace(/\s+/g, ' ')
          .trim()
      );
    }
    if (tds.length < 14 || !tds[8] || !tds[10]) continue;

    const pdfMatch = rowHtml.match(/href="([^"]*informePDF[^"]*)"/i);
    const pdfUrl = normalizeMmradUrl(pdfMatch?.[1] ?? null);

    let dicomUrl = null;
    const dicomMatch = rowHtml.match(
      /window\.open\('(\/ingrad-ris-informehtml\/UtilServlet\?a=3[^']+)'/
    );
    if (dicomMatch?.[1]) dicomUrl = `${MMRAD_BASE_URL}${dicomMatch[1]}`;
    const universitasMatch = rowHtml.match(
      /window\.open\('(https:\/\/ris\.mmrad\.cl\/group\/[^']*abrirestudio[^']*)'/
    );
    const universitasUrl = normalizeMmradUrl(universitasMatch?.[1]?.replace(/&amp;/g, '&'));
    if (universitasUrl) dicomUrl = universitasUrl;

    let informeHtmlUrl = null;
    for (const pattern of [
      /href="([^"]*(?:informehtml|UtilServlet\?a=1)[^"]*)"/i,
      /window\.open\('([^']*(?:informehtml|UtilServlet\?a=1)[^']*)'/i,
      /javascript:window\.open\('([^']*(?:informehtml|UtilServlet\?a=1)[^']*)'\);?/i,
    ]) {
      const match = rowHtml.match(pattern);
      if (match?.[1]) {
        informeHtmlUrl = normalizeMmradUrl(match[1]);
        break;
      }
    }

    const portalWebReceiptUrl = extractActionUrlByLabel(rowHtml, 'Comprobante Portal Web paciente');
    exams.push({
      exam: {
        nombre_examen: tds[10] || '',
        fecha_examen: tds[7] || '',
        fecha_asignacion: tds[6] || '',
        mod: tds[11] || '',
        estado: tds[13] || '',
        pdf_url: pdfUrl,
        dicom_url: dicomUrl,
        informe_html_url: informeHtmlUrl,
        portal_web_receipt_url: portalWebReceiptUrl,
        report: null,
      },
      patientId: tds[8] || '',
      patientName: tds[9] || '',
    });
  }
  return exams;
};

const searchExamRows = async (rut, cookies, searchActionUrl, dateFrom, dateTo) => {
  const params = {
    idpaciente: rut,
    fechaexamendesde: isoToRisDate(isCalendarDay(dateFrom) ? dateFrom : '1900-01-01'),
    fechaexamenhasta: isoToRisDate(isCalendarDay(dateTo) ? dateTo : hospitalCalendarDay()),
  };
  const response = await fetchWithHeaders(searchActionUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: cookies,
      Referer: `${MMRAD_BASE_URL}/group/hhangaroa`,
    },
    body: new URLSearchParams(params).toString(),
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error('Error al consultar exámenes desde MMRAD.');
  }
  const html = await response.text();
  if (!isLoggedInRisPage(html)) throw new Error('La sesión MMRAD no está activa.');
  return parseExamRowsFromHTML(html);
};

const examKey = exam =>
  JSON.stringify([exam.fecha_examen, exam.nombre_examen, exam.dicom_url, exam.pdf_url]);

const fetchReportSections = async (reportUrl, cookies) => {
  const response = await fetchWithHeaders(reportUrl, {
    headers: { Cookie: cookies, Referer: `${MMRAD_BASE_URL}/group/hhangaroa` },
  });
  const ok =
    typeof response.ok === 'boolean'
      ? response.ok
      : response.status >= 200 && response.status < 400;
  if (!ok) return null;
  return parseMMRADReportSections(await decodeResponseHtml(response, 'latin1'));
};

const hydrateStructuredCtReports = async (exams, cookies) =>
  Promise.all(
    exams.map(async exam => {
      if ((exam.mod || '').trim().toUpperCase() !== 'CT' || !exam.informe_html_url) return exam;
      try {
        return { ...exam, report: await fetchReportSections(exam.informe_html_url, cookies) };
      } catch {
        return exam;
      }
    })
  );

const fetchMmradPdfBuffer = async (pdfUrl, cookies) => {
  const response = await fetchWithHeaders(pdfUrl, {
    headers: { Cookie: cookies, Referer: `${MMRAD_BASE_URL}/group/hhangaroa` },
  });
  const ok =
    typeof response.ok === 'boolean'
      ? response.ok
      : response.status >= 200 && response.status < 400;
  if (!ok) throw new MmradDocumentUnavailable('Error al obtener el PDF desde MMRAD');
  const buffer = await readResponseWithinLimit(response, MAX_MMRAD_PDF_BYTES);
  if (!buffer) return { ok: false, tooLarge: true };
  if (!buffer.subarray(0, PDF_HEADER_PROBE_BYTES).includes('%PDF-')) {
    throw new MmradDocumentUnavailable('Error al obtener el PDF desde MMRAD');
  }
  return { ok: true, buffer };
};

const fetchMmradPortalReceiptHtml = async (receiptUrl, cookies) => {
  const response = await fetchWithHeaders(receiptUrl, {
    headers: { Cookie: cookies, Referer: `${MMRAD_BASE_URL}/group/hhangaroa` },
  });
  const ok =
    typeof response.ok === 'boolean'
      ? response.ok
      : response.status >= 200 && response.status < 400;
  if (!ok) throw new MmradDocumentUnavailable('Error al obtener el comprobante portal desde MMRAD');
  const html = await decodeResponseHtml(response, 'latin1');
  if (html.includes('_58_login')) {
    throw new MmradDocumentUnavailable('Error al obtener el comprobante portal desde MMRAD');
  }
  return html;
};

module.exports = {
  MmradDocumentUnavailable,
  examKey,
  fetchMmradPdfBuffer,
  fetchMmradPortalReceiptHtml,
  hydrateStructuredCtReports,
  parseExamRowsFromHTML,
  parseMMRADReportSections,
  searchExamRows,
};
