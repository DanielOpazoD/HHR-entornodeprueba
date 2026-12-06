const {
  MAX_LAB_LINK_LENGTH,
  parseLabJson,
  readLabJson,
  readLabResponse,
} = require('./labProxySantiago');

const ALLOWED_PROTOCOLS = new Set(['https:', 'http:', 'hhr-syslab-remote:']);
const BLOCKED_HOSTS = new Set([
  'localhost',
  '[::1]',
  '0.0.0.0',
  'metadata.google.internal',
  'metadata',
]);

const isAllowedLabLink = value => {
  if (typeof value !== 'string' || !value || value.length > MAX_LAB_LINK_LENGTH) return false;
  try {
    const url = new URL(value);
    if (!ALLOWED_PROTOCOLS.has(url.protocol) || url.username || url.password) return false;
    if (url.protocol === 'hhr-syslab-remote:') return true;
    const host = url.hostname.toLowerCase();
    return Boolean(host) && !BLOCKED_HOSTS.has(host) && !/^(169\.254\.|127\.)/.test(host);
  } catch {
    return false;
  }
};

const handleHealth = async (fetchLab, res) => {
  try {
    const response = await fetchLab('/health');
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return res.status(200).json({ success: false, connected: false, status: response.status });
    }
    const connected = (await readLabJson(response))?.connected === true;
    return res.status(200).json({ success: connected, connected, status: response.status });
  } catch {
    return res.status(200).json({
      success: false,
      connected: false,
      error: 'El servidor de laboratorio no está disponible. Comprueba el Mac mini.',
    });
  }
};

const handleSearch = async (fetchLab, rut, res) => {
  const cleanRut = typeof rut === 'string' ? rut.trim() : '';
  if (!cleanRut || cleanRut.length > 32) return res.status(400).json({ error: 'RUT es requerido' });

  const response = await fetchLab(`/api/exams?rut=${encodeURIComponent(cleanRut)}`);
  const data = await readLabJson(response);
  return res.status(response.status === 200 ? 200 : 502).json(data);
};

const handleDetails = async (fetchLab, links, res) => {
  if (
    !Array.isArray(links) ||
    !links.length ||
    links.length > 3 ||
    !links.every(isAllowedLabLink)
  ) {
    return res.status(400).json({ error: 'Se requiere un array de links' });
  }

  const response = await fetchLab('/api/exams/details', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ links }),
  });
  const data = await readLabJson(response);
  return res.status(response.status === 200 ? 200 : 502).json(data);
};

const handlePdf = async (fetchLab, link, res) => {
  if (!isAllowedLabLink(link)) return res.status(400).json({ error: 'link es requerido' });

  const response = await fetchLab(`/api/exams/pdf?link=${encodeURIComponent(link)}`);
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return res.status(502).type('text').send('Error al obtener el PDF del servidor de laboratorio');
  }

  const bytes = await readLabResponse(response);
  if (!bytes || bytes.subarray(0, 4).toString() !== '%PDF') {
    return res
      .status(502)
      .type('text')
      .send('El servidor no entregó un PDF válido de laboratorio.');
  }
  return res.status(200).type('application/pdf').send(bytes);
};

const CLASSIC_ACTIONS = new Map([
  ['health', handleHealth],
  ['search', handleSearch],
  ['details', handleDetails],
  ['pdf', handlePdf],
]);

const handleSyslabClassicAction = async (action, fetchLab, req, query, res) => {
  const handler = CLASSIC_ACTIONS.get(action);
  if (!handler) {
    return res.status(400).json({ error: 'Acción no válida. Use: health, search, details, pdf' });
  }
  const allowGet = action !== 'details';
  const allowPost = action !== 'health';
  if (!(allowGet && req.method === 'GET') && !(allowPost && req.method === 'POST')) {
    return res.status(405).json({ error: 'Método no permitido.' });
  }
  if (action === 'health') return handler(fetchLab, res);
  const key = action === 'pdf' ? 'link' : action === 'search' ? 'rut' : 'links';
  if (req.method === 'GET') return handler(fetchLab, query.get(key), res);

  const body = parseLabJson(req);
  if (!body.ok) return res.status(400).json({ error: body.error });
  return handler(fetchLab, body.value[key], res);
};

module.exports = { CLASSIC_ACTIONS, handleSyslabClassicAction };
