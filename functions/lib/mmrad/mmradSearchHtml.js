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

const isoToRisDate = isoDate => {
  const [y, m, d] = isoDate.split('-');
  return `${d}/${m}/${y}`;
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

const extractAnchorTargetUrl = rawAttrs => {
  const attrs = String(rawAttrs || '');
  const hrefMatch =
    attrs.match(/\bhref\s*=\s*"([^"]+)"/i) || attrs.match(/\bhref\s*=\s*'([^']+)'/i);
  const onclickMatch =
    attrs.match(/\bonclick\s*=\s*"([^"]+)"/i) || attrs.match(/\bonclick\s*=\s*'([^']+)'/i);

  for (const candidate of [hrefMatch?.[1], onclickMatch?.[1]].filter(Boolean)) {
    const decoded = decodeHtmlEntities(candidate).trim();
    if (!decoded || decoded.startsWith('#')) continue;
    const windowOpen = decoded.match(/window\.open\(\s*['"]([^'"]+)['"]/i);
    if (windowOpen?.[1]) {
      const url = normalizeMmradUrl(windowOpen[1]);
      if (url) return url;
      continue;
    }
    if (/^javascript:/i.test(decoded)) continue;
    const url = normalizeMmradUrl(decoded);
    if (url) return url;
  }
  return null;
};

const extractIdPrestacion = urlStr => {
  try {
    const parsed = new URL(urlStr);
    return (
      parsed.searchParams.get('idprestacion') ||
      parsed.searchParams.get('_1_WAR_ingradrisinformehtml_idprestacion') ||
      ''
    ).trim();
  } catch {
    return '';
  }
};

const isPdfReportUrl = urlStr => {
  const lower = String(urlStr || '').toLowerCase();
  return (
    lower.includes('informepdf') ||
    lower.includes('/portlet_action/pdf/ver') ||
    lower.includes('%2fportlet_action%2fpdf%2fver')
  );
};

const isHtmlReportUrl = urlStr => {
  const lower = String(urlStr || '').toLowerCase();
  if (/ingrad-ris-informehtml\/utilservlet\?[^#]*\ba=1(?:&|$)/i.test(lower)) return true;
  return (
    lower.includes('ingradrisinformehtml') &&
    /[?&](?:_1_war_ingradrisinformehtml_)?a=1(?:&|$)/i.test(lower)
  );
};

const isDicomViewerUrl = urlStr => {
  const lower = String(urlStr || '').toLowerCase();
  if (lower.includes('abrirestudio')) return true;
  if (/ingrad-ris-informehtml\/utilservlet\?[^#]*\ba=3(?:&|$)/i.test(lower)) return true;
  return (
    lower.includes('ingradrisinformehtml') &&
    /[?&](?:_1_war_ingradrisinformehtml_)?a=3(?:&|$)/i.test(lower)
  );
};

const cleanReportActionLabel = (rawLabel, fallbackName) => {
  const cleaned = String(rawLabel || '')
    .replace(/^Descargar\s+Informe\s*/i, '')
    .replace(/^Ver\s+Informe(?:\s+HTML5(?:\s*\(BETA\))?)?\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || String(fallbackName || '').trim();
};

const parseExamRowsFromHTML = html => {
  const rawHtml = String(html || '');
  const exams = [];
  const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch;
  while ((rowMatch = rowRegex.exec(rawHtml)) !== null) {
    const rowHtml = rowMatch[1];
    if (!rowHtml) continue;
    const tdRegex = /<td[^>]*>([\s\S]*?)<\/td>/gi;
    const tds = [];
    let tdMatch;
    let tdIndex = 0;
    while ((tdMatch = tdRegex.exec(rowHtml)) !== null) {
      const cellRaw = String(tdMatch[1] ?? '');
      const preparedCell =
        tdIndex === 10
          ? cellRaw.replace(/<br\s*\/?>/gi, ' · ')
          : cellRaw.replace(/<br\s*\/?>/gi, ' ');
      tds.push(
        decodeHtmlEntities(preparedCell)
          .replace(/<[^>]+>/g, '')
          .replace(/\s*·\s*/g, ' · ')
          .replace(/^(?:\s*·\s*)+|(?:\s*·\s*)+$/g, '')
          .replace(/\s+/g, ' ')
          .trim()
      );
      tdIndex += 1;
    }
    if (tds.length < 14 || !tds[8] || !tds[10]) continue;

    const examName = tds[10] || '';
    const mod = tds[11] || '';
    const isCt = isReportedCtModality(mod, examName);

    let dicomUrl = null;
    let universitasUrl = null;
    let portalWebReceiptUrl = null;
    /** @type {Array<{ label: string, idprestacion: string, pdf_url: string | null, informe_html_url: string | null }>} */
    const ctReports = [];

    /** @param {{ label: string, idprestacion: string, pdfUrl?: string | null, htmlUrl?: string | null }} item */
    const upsertCtReport = ({ label, idprestacion, pdfUrl = null, htmlUrl = null }) => {
      let entry = idprestacion
        ? ctReports.find(item => item.idprestacion === idprestacion)
        : undefined;
      if (!entry && label) {
        // Legacy links may omit the ID. A matching label cannot override two known IDs.
        const normalizedLabel = stripAccents(label).toUpperCase();
        const matches = ctReports.filter(
          item =>
            (!idprestacion || !item.idprestacion) &&
            stripAccents(item.label).toUpperCase() === normalizedLabel &&
            ((pdfUrl && !item.pdf_url) || (htmlUrl && !item.informe_html_url))
        );
        if (matches.length === 1) entry = matches[0];
      }
      if (!entry) {
        entry = {
          label: label || examName,
          idprestacion: idprestacion || '',
          pdf_url: null,
          informe_html_url: null,
        };
        ctReports.push(entry);
      }
      if (!entry.idprestacion && idprestacion) entry.idprestacion = idprestacion;
      if (pdfUrl && !entry.pdf_url) entry.pdf_url = pdfUrl;
      if (htmlUrl && !entry.informe_html_url) entry.informe_html_url = htmlUrl;
      if ((!entry.label || entry.label === examName) && label) entry.label = label;
    };

    const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let anchorMatch;
    while ((anchorMatch = anchorRegex.exec(rowHtml)) !== null) {
      const attrs = anchorMatch[1] || '';
      const label = decodeHtmlEntities(String(anchorMatch[2] || ''))
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const url = extractAnchorTargetUrl(attrs);
      if (!url) continue;

      const labelLower = label.toLocaleLowerCase('es-CL');

      if (labelLower.includes('comprobante portal web paciente')) {
        if (!portalWebReceiptUrl) portalWebReceiptUrl = url;
        continue;
      }

      if (url.toLowerCase().includes('abrirestudio')) {
        universitasUrl = url;
        continue;
      }

      if (isDicomViewerUrl(url)) {
        if (!dicomUrl) dicomUrl = url;
        continue;
      }

      if (isCt) {
        if (
          isPdfReportUrl(url) ||
          (labelLower.startsWith('descargar informe') && !labelLower.includes('quien descargo'))
        ) {
          upsertCtReport({
            label: cleanReportActionLabel(label, examName),
            idprestacion: extractIdPrestacion(url),
            pdfUrl: url,
          });
          continue;
        }
        if (isHtmlReportUrl(url)) {
          upsertCtReport({
            label: cleanReportActionLabel(label, examName),
            idprestacion: extractIdPrestacion(url),
            htmlUrl: url,
          });
        }
      }
    }

    if (universitasUrl) dicomUrl = universitasUrl;

    const baseExam = {
      nombre_examen: examName,
      fecha_examen: tds[7] || '',
      fecha_asignacion: tds[6] || '',
      mod,
      estado: tds[13] || '',
      dicom_url: dicomUrl,
      portal_web_receipt_url: portalWebReceiptUrl,
      report: null,
    };

    // Multi-prestación CT rows (e.g. two anatomical regions in one <tr>) expand into one
    // exam item per reported prestación so every PDF and structured report is hydrated.
    if (isCt && ctReports.length > 1) {
      for (const reportEntry of ctReports) {
        exams.push({
          exam: {
            ...baseExam,
            nombre_examen: reportEntry.label || examName,
            pdf_url: reportEntry.pdf_url,
            informe_html_url: reportEntry.informe_html_url,
          },
          patientId: tds[8] || '',
          patientName: tds[9] || '',
        });
      }
    } else {
      const single = isCt ? ctReports[0] : null;
      exams.push({
        exam: {
          ...baseExam,
          pdf_url: single?.pdf_url ?? null,
          informe_html_url: single?.informe_html_url ?? null,
        },
        patientId: tds[8] || '',
        patientName: tds[9] || '',
      });
    }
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
  JSON.stringify([
    exam.fecha_examen,
    exam.nombre_examen,
    exam.dicom_url,
    exam.pdf_url || exam.informe_html_url,
  ]);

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
  examKey,
  extractEmbeddedPdfBufferFromHtml,
  fetchMmradPdfBuffer,
  fetchMmradPortalReceiptHtml,
  hydrateStructuredCtReports,
  isReportedCtModality,
  parseExamRowsFromHTML,
  parseMMRADReportSections,
  searchExamRows,
};
