const { isInvalidLabBody, parseLabJson, readLabJson } = require('./labProxySantiago');
const { isAllowedLabLink } = require('./syslabClassicActions');

const ALLOWED_JOB_STATUSES = new Set([200, 202, 400, 401, 404, 409, 429, 503]);
const JOB_ID_ACTIONS = new Set(['job-status', 'job-result', 'job-cancel', 'job-retry']);
const JOB_ACTIONS = new Set([...JOB_ID_ACTIONS, 'job-create', 'census-state', 'census-review']);
const MAX_DETAILS_JOB_LINKS = 100;
const MAX_CENSUS_JOB_PATIENTS = 80;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const isBoundedText = (value, maxLength) =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength;

const sanitizeCensusPatientsPayload = raw => {
  if (!Array.isArray(raw.patients) || raw.patients.length > MAX_CENSUS_JOB_PATIENTS) {
    return null;
  }
  const patients = [];
  for (const item of raw.patients) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const { rutBody, episodeId, admissionDate } = item;
    if (
      typeof rutBody !== 'string' ||
      !/^\d{5,9}$/.test(rutBody.trim()) ||
      (episodeId !== undefined &&
        episodeId !== null &&
        (typeof episodeId !== 'string' || episodeId.length > 128)) ||
      (admissionDate !== undefined &&
        admissionDate !== null &&
        (typeof admissionDate !== 'string' ||
          (admissionDate !== '' && !ISO_DATE_RE.test(admissionDate))))
    ) {
      return null;
    }
    patients.push({
      rutBody: rutBody.trim(),
      ...(episodeId !== undefined ? { episodeId } : {}),
      ...(admissionDate !== undefined ? { admissionDate } : {}),
    });
  }
  const result = { patients };
  if (raw.date !== undefined) {
    if (typeof raw.date !== 'string' || !ISO_DATE_RE.test(raw.date)) return null;
    result.date = raw.date;
  }
  if (raw.recordDate !== undefined) {
    if (typeof raw.recordDate !== 'string' || !ISO_DATE_RE.test(raw.recordDate)) return null;
    result.recordDate = raw.recordDate;
  }
  return result;
};

const isJobProgressReadAction = action =>
  action === 'job-status' || action === 'job-result' || action === 'census-state';

const handleSyslabJobAction = async (action, fetchLab, req, query, owner, res) => {
  const read = action === 'job-status' || action === 'job-result';
  if (req.method !== 'POST' && !(read && req.method === 'GET')) {
    return res.status(405).json({ error: 'Método no permitido.' });
  }
  if (req.method === 'POST' && isInvalidLabBody(req)) {
    return res.status(400).json({ error: 'Solicitud no válida.' });
  }

  let path;
  let payload = {};
  if (JOB_ID_ACTIONS.has(action)) {
    const useQuery = req.method === 'GET' || query.has('id');
    const fields = useQuery
      ? { ok: true, value: { id: query.get('id'), offset: query.get('offset') ?? '0' } }
      : parseLabJson(req);
    if (!fields.ok) return res.status(400).json({ error: 'Solicitud no válida.' });

    const { id, offset = '0' } = fields.value;
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) {
      return res.status(400).json({ error: 'Trabajo no válido.' });
    }
    path = `/api/jobs/${id}`;
    if (action === 'job-result') {
      if (!['number', 'string'].includes(typeof offset) || !/^\d{1,6}$/.test(String(offset))) {
        return res.status(400).json({ error: 'Desplazamiento no válido.' });
      }
      path += `/result?offset=${encodeURIComponent(offset)}`;
    } else if (!read) {
      path += action === 'job-cancel' ? '/cancel' : '/retry';
    }
  } else {
    const body = parseLabJson(req);
    if (!body.ok) return res.status(400).json({ error: 'Solicitud no válida.' });
    const raw = body.value;
    if (action === 'job-create') {
      if (raw.kind === 'details') {
        if (
          !Array.isArray(raw.links) ||
          raw.links.length < 1 ||
          raw.links.length > MAX_DETAILS_JOB_LINKS ||
          !raw.links.every(link => isAllowedLabLink(link))
        ) {
          return res.status(400).json({ error: 'Enlaces de informe no válidos.' });
        }
        payload = { kind: 'details', links: raw.links };
        path = '/api/jobs/details';
      } else if (raw.kind === 'census') {
        const sanitized = sanitizeCensusPatientsPayload(raw);
        if (!sanitized) return res.status(400).json({ error: 'Listado de pacientes no válido.' });
        payload = { kind: 'census', ...sanitized };
        path = '/api/jobs/census';
      } else {
        return res.status(400).json({ error: 'Tipo no válido.' });
      }
    } else if (action === 'census-state') {
      const sanitized = sanitizeCensusPatientsPayload(raw);
      if (!sanitized) return res.status(400).json({ error: 'Listado de pacientes no válido.' });
      payload = sanitized;
      path = '/api/census/state';
    } else {
      if (!isBoundedText(raw.id, 128) || !isBoundedText(raw.revision, 128)) {
        return res.status(400).json({ error: 'Revisión de laboratorio no válida.' });
      }
      payload = { id: raw.id.trim(), revision: raw.revision.trim() };
      path = '/api/census/review';
    }
  }

  const response = await fetchLab(path, {
    method: read ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', 'X-HHR-Lab-Owner': owner },
    ...(!read ? { body: JSON.stringify(payload) } : {}),
  });
  const data = await readLabJson(response);
  return res.status(ALLOWED_JOB_STATUSES.has(response.status) ? response.status : 502).json(data);
};

module.exports = { JOB_ACTIONS, handleSyslabJobAction, isJobProgressReadAction };
