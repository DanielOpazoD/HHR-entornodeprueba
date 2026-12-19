const {
  createSlidingRateLimiter,
  isOriginAllowed,
  readQueryParams,
} = require('../http/santiagoHttpBoundary');
const {
  MAX_LAB_LINK_LENGTH,
  RETRY_AFTER_SECONDS,
  applyLabCors,
  authenticateLabRequest,
  createLabProxyFetch,
  createLabSantiagoFunction,
  getLaboratoryOwner,
  isInvalidLabBody,
  isLabTimeout,
  parseLabJson,
  readLabProxyConfig,
  readLabResponse,
  resolveLabClientIp,
  writeLabTelemetry,
} = require('./labProxySantiago');

const EXALAB_UPSTREAM_TIMEOUT_MS = 45_000;
const CHROME_EXTENSION_ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/;
const ALLOWED_STATUSES = new Set([200, 400, 401, 409, 429, 503]);
const ACTIONS = new Map([
  ['status', { method: 'GET', path: '/session' }],
  ['pair', { method: 'POST', path: '/pair' }],
  ['connect', { method: 'POST', path: '/session/connect' }],
  ['disconnect', { method: 'POST', path: '/session' }],
  ['search', { method: 'POST', path: '/search' }],
  ['pdf', { method: 'GET', path: '/pdf' }],
]);

const readExalabPayload = (req, action) => {
  if (!req.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return { error: 'Se requiere JSON.' };
  }
  const parsed = parseLabJson(req);
  if (!parsed.ok) return { error: 'Solicitud JSON no válida.' };
  const { rut, from, to, pair, session, expectedOwner } = parsed.value;
  if (action === 'search') return { value: { rut, from, to } };
  return {
    value: {
      pair,
      session,
      // The bridge checks silent reconnections against the consenting account.
      ...(typeof expectedOwner === 'string' && /^[a-f0-9]{16}$/.test(expectedOwner)
        ? { expectedOwner }
        : {}),
    },
  };
};

const createExalabProxySantiagoHandler = ({
  verifyIdToken,
  resolveRoleForEmail,
  getProxyConfig = readLabProxyConfig,
  fetchImpl = (url, init) => fetch(url, init),
  logRequest = writeLabTelemetry,
}) => {
  const clinicalLimit = createSlidingRateLimiter(20);
  const statusLimit = createSlidingRateLimiter(60);
  const connectLimit = createSlidingRateLimiter(20);

  return async (req, res) => {
    const query = readQueryParams(req);
    const action = query.get('action') ?? '';
    const target = ACTIONS.get(action);
    const error = (status, message) => res.status(status).json({ success: false, error: message });
    // Only the bridge's short-lived, single-use capability authorizes connect.
    const connect = action === 'connect';
    if (
      applyLabCors(req, res, {
        allowOrigin: origin =>
          isOriginAllowed(origin) || (connect && CHROME_EXTENSION_ORIGIN.test(origin)),
        originDeniedBody: { success: false, error: 'Origen no autorizado.' },
      })
    )
      return;

    if (!target || (req.method !== target.method && !(action === 'pdf' && req.method === 'POST'))) {
      return error(400, 'Acción o método no válido.');
    }

    let owner;
    let limited;
    if (connect) {
      limited = connectLimit(resolveLabClientIp(req));
    } else {
      const auth = await authenticateLabRequest(req, {
        verifyIdToken,
        resolveRoleForEmail,
        unauthenticatedMessage: 'Inicia sesión en HHR.',
        forbiddenMessage: 'No autorizado para consultar laboratorio.',
      });
      if (!auth.ok) return error(auth.status, auth.error);
      owner = getLaboratoryOwner(auth.token);
      if (!owner) return error(401, 'Inicia sesión en HHR.');
      limited = (action === 'status' ? statusLimit : clinicalLimit)(auth.uid);
    }
    if (limited) {
      res.set('Retry-After', RETRY_AFTER_SECONDS);
      return error(429, 'Demasiadas consultas. Espera un minuto.');
    }
    if (isInvalidLabBody(req)) return error(400, 'Solicitud no válida.');

    const config = getProxyConfig();
    if (!config) return error(503, 'El puente de laboratorio no está configurado.');

    let path = `/api/exalab${target.path}`;
    let body;
    if (action === 'pdf') {
      const link = req.method === 'GET' ? query.get('link') : parseLabJson(req).value?.link;
      if (
        typeof link !== 'string' ||
        !link.startsWith('hhr-exalab://report/') ||
        link.length > MAX_LAB_LINK_LENGTH
      ) {
        return error(400, 'Informe no válido.');
      }
      path += `?${new URLSearchParams({ link })}`;
    } else if (action === 'search' || connect) {
      const payload = readExalabPayload(req, action);
      if (payload.error) return error(400, payload.error);
      body = JSON.stringify(payload.value);
    }

    const startedAt = Date.now();
    try {
      const fetchLab = createLabProxyFetch(config, fetchImpl, EXALAB_UPSTREAM_TIMEOUT_MS);
      const response = await fetchLab(path, {
        method: action === 'disconnect' ? 'DELETE' : target.method,
        headers: {
          'Content-Type': 'application/json',
          ...(owner ? { 'X-HHR-Lab-Owner': owner } : {}),
        },
        body,
      });
      const bytes = await readLabResponse(response);
      if (!bytes) throw new Error('Upstream laboratory response exceeded size limit.');
      if (action === 'pdf' && response.ok) {
        if (
          bytes.subarray(0, 5).toString() !== '%PDF-' ||
          !bytes.subarray(-2048).includes('%%EOF')
        ) {
          throw new Error('Upstream laboratory PDF is invalid.');
        }
        return res.status(200).type('application/pdf').send(bytes);
      }

      const data = JSON.parse(bytes.toString('utf8'));
      if (typeof data?.success !== 'boolean')
        throw new Error('Upstream laboratory response is invalid.');
      return res.status(ALLOWED_STATUSES.has(response.status) ? response.status : 502).json(data);
    } catch (cause) {
      const timeout = isLabTimeout(cause);
      const status = timeout ? 504 : 502;
      logRequest('exalab', action, status, startedAt);
      return error(
        status,
        timeout
          ? 'Tiempo de espera agotado al consultar Exalab. Vuelve a intentar.'
          : 'No se pudo conectar con Exalab a través del Mac mini. Vuelve a intentar.'
      );
    }
  };
};

const createExalabProxySantiagoFunction = dependencies =>
  createLabSantiagoFunction(createExalabProxySantiagoHandler(dependencies));

module.exports = { createExalabProxySantiagoFunction, createExalabProxySantiagoHandler };
