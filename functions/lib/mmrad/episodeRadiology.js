const { HttpsError } = require('firebase-functions/v2/https');
const { digest } = require('../accounts/accountPolicy');
const { canAccessMmradRole } = require('../auth/rolePredicates');
const { createRateLimiter } = require('../http/santiagoHttpBoundary');
const { addCalendarDays, isCalendarDay } = require('../hospitalCalendarDay');
const { isValidRut, normalizeRut } = require('./mmradRutSupport');
const { withMMRADSession } = require('./mmradSession');
const {
  fetchMmradPdfBuffer,
  hydrateStructuredCtReports,
  isReportedCtModality,
  searchExamRows,
  extractIdPrestacion,
} = require('./mmradSearchHtml');

const invalid = () => new HttpsError('invalid-argument', 'No se pudo verificar el TAC solicitado.');

// Match the exact registration, including the verifier. Never resolve a URL supplied by the device.
function selectStudies(rows, rut, from, scope) {
  const studies = new Map();
  for (const { patientId, exam } of rows) {
    if (
      !isReportedCtModality(exam.mod, exam.nombre_examen) ||
      (!exam.pdf_url && !exam.informe_html_url)
    )
      continue;
    if (!isValidRut(patientId) || normalizeRut(patientId) !== rut) throw invalid();
    const stamp = /^(\d{2})[/.-](\d{2})[/.-](\d{4})(?:\s+(\d{2}:\d{2}))?/.exec(exam.fecha_examen);
    if (!stamp) throw invalid();
    const day = [stamp[3], stamp[2], stamp[1]].join('-');
    if (!isCalendarDay(day)) throw invalid();
    if (day < from) continue;
    const name = exam.nombre_examen || 'TAC';
    const pdfId = extractIdPrestacion(exam.pdf_url);
    const textId = extractIdPrestacion(exam.informe_html_url);
    if (pdfId && textId && pdfId !== textId) throw invalid();
    const key = pdfId || textId || [exam.pdf_url, exam.informe_html_url];
    const id = digest(JSON.stringify([scope, rut, exam.fecha_examen, name, key]));
    const date = [stamp[1] + '-' + stamp[2] + '-' + stamp[3], stamp[4]].filter(Boolean).join(' ');
    const item = {
      id,
      date,
      name,
      pdf: Boolean(exam.pdf_url),
      text: Boolean(exam.informe_html_url),
    };
    studies.set(id, { item, exam, order: day + ' ' + (stamp[4] || '00:00') });
  }
  return [...studies.values()].sort((a, b) => b.order.localeCompare(a.order));
}

function createEpisodeRadiology({
  session = withMMRADSession,
  search = searchExamRows,
  hydrate = hydrateStructuredCtReports,
  pdf = fetchMmradPdfBuffer,
} = {}) {
  const limited = createRateLimiter(20);
  return async (actor, data) => {
    if (!canAccessMmradRole(actor.role))
      throw new HttpsError('permission-denied', 'Sin acceso a Radiología.');
    const { episode, patientRun, admission, action, examId } = data;
    if (
      typeof patientRun !== 'string' ||
      !/^[1-9]\d{5,7}-?[\dK]$/.test(patientRun) ||
      !isValidRut(patientRun) ||
      typeof episode !== 'string' ||
      !/^[a-f0-9]{64}$/.test(episode) ||
      !isCalendarDay(admission) ||
      (action !== 'mmrad-list' && (typeof examId !== 'string' || !/^[a-f0-9]{64}$/.test(examId)))
    )
      throw invalid();
    if (limited(actor.auth.uid))
      throw new HttpsError('resource-exhausted', 'Espera un minuto antes de volver a consultar.');
    const rut = normalizeRut(patientRun);
    const from = addCalendarDays(admission, -7);
    const scope = [actor.auth.uid, actor.deviceId, episode, admission];
    try {
      return await session(async ({ cookies, searchActionUrl }) => {
        if (!searchActionUrl) throw invalid();
        const rows = await search(
          rut.slice(0, -1) + '-' + rut.slice(-1),
          cookies,
          searchActionUrl,
          from
        );
        const studies = selectStudies(rows, rut, from, scope);
        if (action === 'mmrad-list') return { studies: studies.map(study => study.item) };
        const selected = studies.find(study => study.item.id === examId);
        if (!selected) throw invalid();
        const { exam } = selected;
        if (action === 'mmrad-text' && exam.informe_html_url) {
          const [result] = await hydrate([exam], cookies);
          if (!result?.report?.findings && !result?.report?.impression)
            throw new HttpsError('unavailable', 'Texto no disponible. Consulta el PDF original.');
          return { examId, report: result.report };
        }
        if (action !== 'mmrad-pdf' || !exam.pdf_url) throw invalid();
        const result = await pdf(exam.pdf_url, cookies);
        if (!result.ok || !result.buffer) throw new HttpsError('unavailable', 'PDF no disponible.');
        return { examId, pdfBase64: result.buffer.toString('base64') };
      });
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      throw new HttpsError('unavailable', 'No se pudo consultar MMRAD.');
    }
  };
}
module.exports = { createEpisodeRadiology };
