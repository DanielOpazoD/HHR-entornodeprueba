const { hospitalCalendarDay, isCalendarDay } = require('../hospitalCalendarDay');
const {
  MMRAD_BASE_URL,
  fetchWithHeaders,
  isLoggedInRisPage,
  normalizeMmradUrl,
} = require('./mmradSession');
const {
  decodeHtmlEntities,
  isReportedCtModality,
  parseMMRADReportSections,
  stripAccents,
} = require('./mmradReportParser');
const {
  MmradDocumentUnavailable,
  extractEmbeddedPdfBufferFromHtml,
  fetchMmradPdfBuffer,
  fetchMmradPortalReceiptHtml,
  hydrateStructuredCtReports,
} = require('./mmradDocumentFetcher');

const isoToRisDate = isoDate => {
  const [y, m, d] = isoDate.split('-');
  return `${d}/${m}/${y}`;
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

module.exports = {
  extractIdPrestacion,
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
