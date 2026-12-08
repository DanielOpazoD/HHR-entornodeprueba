const {
  MAX_LAB_LINK_LENGTH,
  parseLabJson,
  readLabJson,
  readLabResponse,
} = require('./labProxySantiago');

const REMOTE_REPORT_LINK_PATTERN = /^hhr-syslab-remote:\/\/report\/[^\s#?]+$/i;

const parseAllowedLinkOrigins = rawOrigins => {
  const origins = new Set();
  if (typeof rawOrigins !== 'string' || !rawOrigins.trim()) return origins;
  for (const entry of rawOrigins.split(',')) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (
        (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
        !parsed.username &&
        !parsed.password &&
        !parsed.search &&
        !parsed.hash &&
        (parsed.pathname === '/' || parsed.pathname === '')
      ) {
        origins.add(parsed.origin);
      }
    } catch {
      // Ignore malformed origin entries so a bad env token cannot weaken validation.
    }
  }
  return origins;
};

const isAllowedLabLink = (value, env = process.env) => {
  if (typeof value !== 'string' || !value || value.length > MAX_LAB_LINK_LENGTH) return false;
  try {
    const url = new URL(value);
    if (url.username || url.password) return false;
    if (url.protocol === 'hhr-syslab-remote:') {
      return REMOTE_REPORT_LINK_PATTERN.test(value);
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
    const allowedOrigins = parseAllowedLinkOrigins(env?.SYSLAB_ALLOWED_LINK_ORIGINS);
    return allowedOrigins.has(url.origin);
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
    !links.every(link => isAllowedLabLink(link))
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

const handleSyslabClassicAction = async (action, fetchLab, req, _query, res) => {
  const handler = CLASSIC_ACTIONS.get(action);
  if (!handler) {
    return res.status(400).json({ error: 'Acción no válida. Use: health, search, details, pdf' });
  }
  if (action === 'health') {
    if (req.method !== 'GET') return res.status(405).json({ error: 'Método no permitido.' });
    return handler(fetchLab, res);
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método no permitido.' });
  }
  const key = action === 'pdf' ? 'link' : action === 'search' ? 'rut' : 'links';
  const body = parseLabJson(req);
  if (!body.ok) return res.status(400).json({ error: body.error });
  return handler(fetchLab, body.value[key], res);
};

module.exports = { CLASSIC_ACTIONS, handleSyslabClassicAction, isAllowedLabLink };
