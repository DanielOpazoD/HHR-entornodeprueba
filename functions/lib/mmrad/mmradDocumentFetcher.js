const {
  MMRAD_BASE_URL,
  decodeResponseHtml,
  fetchWithHeaders,
  readResponseWithinLimit,
} = require('./mmradSession');
const { isReportedCtModality, parseMMRADReportSections } = require('./mmradReportParser');

const MAX_MMRAD_PDF_BYTES = 15 * 1024 * 1024;
const PDF_HEADER_PROBE_BYTES = 1024;

class MmradDocumentUnavailable extends Error {
  constructor(message) {
    super(message);
    this.name = 'MmradDocumentUnavailable';
  }
}

const fetchReportSections = async (reportUrl, cookies) => {
  const response = await fetchWithHeaders(reportUrl, {
    headers: { Cookie: cookies, Referer: `${MMRAD_BASE_URL}/group/hhangaroa` },
  });
  const ok =
    typeof response.ok === 'boolean'
      ? response.ok
      : response.status >= 200 && response.status < 400;
  if (!ok) return null;
  return parseMMRADReportSections(await decodeResponseHtml(response, 'auto'));
};

const hydrateStructuredCtReports = async (exams, cookies) =>
  Promise.all(
    exams.map(async exam => {
      if (!isReportedCtModality(exam.mod, exam.nombre_examen) || !exam.informe_html_url) {
        return exam;
      }
      try {
        return { ...exam, report: await fetchReportSections(exam.informe_html_url, cookies) };
      } catch {
        return exam;
      }
    })
  );

/**
 * Decodes the Base64 PDF payload embedded inside MMRAD's 2026 `/portlet_action/pdf/ver`
 * HTML download wrapper (`<title>Descargando PDF...</title>` with `var c="JVBERi0..."`).
 */
const extractEmbeddedPdfBufferFromHtml = html => {
  const source = String(html || '');
  if (!source.includes('JVBERi0')) return null;

  const scriptRegex = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let scriptMatch;
  while ((scriptMatch = scriptRegex.exec(source)) !== null) {
    const body = scriptMatch[1] || '';
    const match =
      body.match(
        /(?:var|let|const)\s+[a-zA-Z_$][\w$]*\s*=\s*["'](JVBERi0[A-Za-z0-9+/=\r\n]+)["']/
      ) || body.match(/["'](JVBERi0[A-Za-z0-9+/=\r\n]{40,})["']/);
    if (!match?.[1]) continue;

    const cleanBase64 = match[1].replace(/\s+/g, '');
    const estimatedBytes = Math.floor((cleanBase64.length * 3) / 4);
    if (estimatedBytes > MAX_MMRAD_PDF_BYTES) {
      return { ok: false, tooLarge: true };
    }
    const decoded = Buffer.from(cleanBase64, 'base64');
    if (decoded.length > MAX_MMRAD_PDF_BYTES) {
      return { ok: false, tooLarge: true };
    }
    if (decoded.subarray(0, PDF_HEADER_PROBE_BYTES).includes('%PDF-')) {
      return { ok: true, buffer: decoded };
    }
  }
  return null;
};

const fetchMmradPdfBuffer = async (pdfUrl, cookies) => {
  const response = await fetchWithHeaders(pdfUrl, {
    headers: { Cookie: cookies, Referer: `${MMRAD_BASE_URL}/group/hhangaroa` },
  });
  const ok =
    typeof response.ok === 'boolean'
      ? response.ok
      : response.status >= 200 && response.status < 400;
  if (!ok) throw new MmradDocumentUnavailable('Error al obtener el PDF desde MMRAD');
  // The HTML Base64 wrapper is ~33% larger than the raw PDF; cap read accordingly.
  const maxRawReadBytes = Math.ceil((MAX_MMRAD_PDF_BYTES * 4) / 3) + 64 * 1024;
  const buffer = await readResponseWithinLimit(response, maxRawReadBytes);
  if (!buffer) return { ok: false, tooLarge: true };
  if (buffer.subarray(0, PDF_HEADER_PROBE_BYTES).includes('%PDF-')) {
    if (buffer.length > MAX_MMRAD_PDF_BYTES) return { ok: false, tooLarge: true };
    return { ok: true, buffer };
  }
  const html = buffer.toString('utf8');
  if (html.includes('_58_login')) {
    throw new MmradDocumentUnavailable('Error al obtener el PDF desde MMRAD');
  }
  const embedded = extractEmbeddedPdfBufferFromHtml(html);
  if (embedded) return embedded;
  throw new MmradDocumentUnavailable('Error al obtener el PDF desde MMRAD');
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
  const html = await decodeResponseHtml(response, 'auto');
  if (html.includes('_58_login')) {
    throw new MmradDocumentUnavailable('Error al obtener el comprobante portal desde MMRAD');
  }
  return html;
};

module.exports = {
  MmradDocumentUnavailable,
  extractEmbeddedPdfBufferFromHtml,
  fetchMmradPdfBuffer,
  fetchMmradPortalReceiptHtml,
  hydrateStructuredCtReports,
};
