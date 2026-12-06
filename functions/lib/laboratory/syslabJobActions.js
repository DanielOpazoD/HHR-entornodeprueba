const { isInvalidLabBody, parseLabJson, readLabJson } = require('./labProxySantiago');

const ALLOWED_JOB_STATUSES = new Set([200, 202, 400, 401, 404, 409, 429, 503]);
const JOB_ID_ACTIONS = new Set(['job-status', 'job-result', 'job-cancel', 'job-retry']);
const JOB_ACTIONS = new Set([...JOB_ID_ACTIONS, 'job-create', 'census-state', 'census-review']);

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
    payload = body.value;
    if (action === 'job-create') {
      if (payload.kind !== 'details' && payload.kind !== 'census') {
        return res.status(400).json({ error: 'Tipo no válido.' });
      }
      path = `/api/jobs/${payload.kind}`;
    } else {
      path = action === 'census-state' ? '/api/census/state' : '/api/census/review';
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
