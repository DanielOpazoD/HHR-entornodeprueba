const { HttpsError } = require('firebase-functions/v2/https');
const { addCalendarDays, isCalendarDay } = require('../hospitalCalendarDay');
const { isValidRut } = require('../mmrad/mmradRutSupport');
const { resolveFirebaseProjectId } = require('../runtime/runtimeConfig');
const { createSlidingRateLimiter } = require('../http/santiagoHttpBoundary');
const {
  createLabProxyFetch,
  getLaboratoryOwner,
  readLabJson,
  readLabResponse,
  readLabProxyConfig,
} = require('./labProxySantiago');

const invalid = () => new HttpsError('invalid-argument', 'Consulta de laboratorio inválida.');
const unavailable = () => new HttpsError('unavailable', 'El puente de laboratorio no respondió.');
const validJob = id =>
  typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);

// Syslab labels are island calendar dates, not UTC instants. Keep the same report
// number, date and time as the local reader, never a link as a report identifier.
function ordersInWindow(orders, admission) {
  if (!Array.isArray(orders)) throw unavailable();
  const from = addCalendarDays(admission, -7);
  const seen = new Set();
  const selected = [];
  for (const { id, date, time = '', link, exams, origin } of orders) {
    const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date);
    if (!parts?.[1] || !parts[2]) throw unavailable();
    const day = [parts[3], parts[2].padStart(2, '0'), parts[1].padStart(2, '0')].join('-');
    if (!isCalendarDay(day)) throw unavailable();
    if (day < from) continue;
    if (
      typeof id !== 'string' ||
      !/^\d+$/.test(id) ||
      seen.has(id) ||
      typeof time !== 'string' ||
      !/^(?:([01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)?$/.test(time) ||
      typeof link !== 'string' ||
      !/^hhr-syslab-remote:\/\/report\/[\w-]{1,4069}$/.test(link)
    )
      throw unavailable();
    seen.add(id);
    selected.push({
      exam: { id, date, time },
      exams,
      origin,
      link,
      sort: day + time.replace(/^(\d):/, '0$1:'),
    });
  }
  return selected.sort((a, b) => b.sort.localeCompare(a.sort)).slice(0, 100);
}

function listEntry({ exam, exams, origin }) {
  return {
    ...exam,
    exams: Array.isArray(exams) ? exams.filter(name => typeof name === 'string').slice(0, 80) : [],
    origin: typeof origin === 'string' ? origin : '',
  };
}

// Resolve the exact order again, including for a list originally read on the LAN.
// The Mac mini checks the RUN against the PDF headers before returning the original.
async function readOrderPdf(fetchLab, orders, { examId, date, time }) {
  const order = orders.find(
    ({ exam }) => exam.id === examId && exam.date === date && exam.time === time
  );
  if (!order) throw unavailable();
  const response = await fetchLab('/api/exams/pdf?link=' + encodeURIComponent(order.link));
  if (
    response.status !== 200 ||
    response.headers.get('content-type')?.split(';')[0] !== 'application/pdf'
  ) {
    await response.body?.cancel().catch(() => undefined);
    throw unavailable();
  }
  const bytes = await readLabResponse(response);
  if (
    !bytes ||
    bytes.subarray(0, 5).toString() !== '%PDF-' ||
    !bytes.subarray(-1024).includes('%%EOF')
  )
    throw unavailable();
  return { ...order.exam, pdfBase64: bytes.toString('base64') };
}

// Device grants never become Firebase tokens. Keep the private bridge credential
// and all sealed report links on the server. Never accept a report URL from the caller.
function createEpisodeLabBridge({ config = readLabProxyConfig, fetchImpl = fetch } = {}) {
  const searches = createSlidingRateLimiter(20);
  const polls = createSlidingRateLimiter(60);
  return async (actor, data) => {
    const { episode, action, patientRun, admission, jobId, offset } = data;
    if (typeof episode !== 'string' || !/^[a-f0-9]{64}$/.test(episode)) throw invalid();
    const lookup = ['labs-remote-start', 'labs-remote-list', 'labs-remote-pdf'].includes(action);
    if (lookup) {
      if (
        typeof patientRun !== 'string' ||
        !/^[1-9]\d{5,7}-?[\dK]$/.test(patientRun) ||
        !isValidRut(patientRun) ||
        !isCalendarDay(admission) ||
        (action === 'labs-remote-pdf' &&
          (typeof data.examId !== 'string' ||
            !/^\d+$/.test(data.examId) ||
            typeof data.date !== 'string' ||
            typeof data.time !== 'string'))
      )
        throw invalid();
    } else if (
      action !== 'labs-remote-poll' ||
      !validJob(jobId) ||
      !Number.isInteger(offset) ||
      offset < 0 ||
      offset >= 100
    )
      throw invalid();
    const uid = actor.auth.uid;
    if ((lookup ? searches : polls)(uid))
      throw new HttpsError('resource-exhausted', 'Espera un minuto para volver a consultar.');
    const owner = getLaboratoryOwner({
      aud: resolveFirebaseProjectId(),
      sub: JSON.stringify(['episode-labs', uid, actor.deviceId, episode]),
    });
    const settings = config();
    if (!settings) throw unavailable();
    const fetchLab = createLabProxyFetch(settings, fetchImpl, 18_000);
    const call = async (path, body) => {
      const response = await fetchLab(path, {
        headers: { 'X-HHR-Lab-Owner': owner, 'Content-Type': 'application/json' },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      });
      const result = await readLabJson(response);
      if (!response.ok || result?.success !== true) throw unavailable();
      return result;
    };
    try {
      if (lookup) {
        const rut = patientRun.replace('-', '').slice(0, -1);
        const orders = ordersInWindow((await call('/api/exams?rut=' + rut)).data, admission);
        if (action === 'labs-remote-list') return { exams: orders.map(listEntry) };
        if (action === 'labs-remote-pdf') return await readOrderPdf(fetchLab, orders, data);
        if (!orders.length) return { exams: [] };
        const { job } = await call('/api/jobs/details', { links: orders.map(row => row.link) });
        if (!validJob(job?.id) || job.kind !== 'details' || job.total !== orders.length)
          throw unavailable();
        return { jobId: job.id, exams: orders.map(row => row.exam) };
      }
      const path = '/api/jobs/' + jobId;
      const { job } = await call(path);
      if (
        job?.id !== jobId ||
        job.kind !== 'details' ||
        !Number.isInteger(job.total) ||
        job.total <= offset ||
        job.total > 100
      )
        throw unavailable();
      if (job.status === 'queued' || job.status === 'running') return { pending: true };
      if (job.status !== 'completed' || job.completed !== job.total) throw unavailable();
      const {
        data: rows,
        omittedIndices,
        nextOffset,
      } = await call(path + '/result?offset=' + offset);
      return { jobId, total: job.total, rows, omittedIndices, nextOffset };
    } catch {
      // Upstream exceptions can include URLs and report references.
      throw unavailable();
    }
  };
}

module.exports = { createEpisodeLabBridge };
