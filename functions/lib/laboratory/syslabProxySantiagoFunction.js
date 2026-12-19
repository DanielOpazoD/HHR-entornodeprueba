const { createSlidingRateLimiter, readQueryParams } = require('../http/santiagoHttpBoundary');
const {
  RETRY_AFTER_SECONDS,
  applyLabCors,
  authenticateLabRequest,
  createLabProxyFetch,
  createLabSantiagoFunction,
  getLaboratoryOwner,
  isLabTimeout,
  readLabProxyConfig,
  writeLabTelemetry,
} = require('./labProxySantiago');
const { CLASSIC_ACTIONS, handleSyslabClassicAction } = require('./syslabClassicActions');
const {
  JOB_ACTIONS,
  handleSyslabJobAction,
  isJobProgressReadAction,
} = require('./syslabJobActions');

const SYSLAB_UPSTREAM_TIMEOUT_MS = 50_000;

const createSyslabProxySantiagoHandler = ({
  verifyIdToken,
  resolveRoleForEmail,
  getProxyConfig = () => readLabProxyConfig(true),
  fetchImpl = (url, init) => fetch(url, init),
  logRequest = writeLabTelemetry,
}) => {
  const clinicalLimit = createSlidingRateLimiter(20);
  const progressLimit = createSlidingRateLimiter(60);

  return async (req, res) => {
    if (applyLabCors(req, res)) return;

    const auth = await authenticateLabRequest(req, { verifyIdToken, resolveRoleForEmail });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });

    const query = readQueryParams(req);
    const action = query.get('action') ?? '';
    const limited = isJobProgressReadAction(action) ? progressLimit : clinicalLimit;
    if (limited(auth.uid)) {
      res.set('Retry-After', RETRY_AFTER_SECONDS);
      return res
        .status(429)
        .json({ error: 'Demasiadas solicitudes. Intente de nuevo en un minuto.' });
    }

    const config = getProxyConfig();
    if (!config) {
      return res.status(action === 'health' ? 200 : 503).json({
        success: false,
        connected: false,
        error: 'El servicio de laboratorio no está configurado.',
      });
    }
    const fetchLab = createLabProxyFetch(config, fetchImpl, SYSLAB_UPSTREAM_TIMEOUT_MS);
    const startedAt = Date.now();
    try {
      if (JOB_ACTIONS.has(action)) {
        const owner = getLaboratoryOwner(auth.token);
        if (!owner) return res.status(401).json({ error: 'Sesión de operador requerida.' });
        return await handleSyslabJobAction(action, fetchLab, req, query, owner, res);
      }
      return await handleSyslabClassicAction(action, fetchLab, req, query, res);
    } catch (error) {
      const timeout = isLabTimeout(error);
      return res.status(timeout ? 504 : 502).json({
        success: false,
        error: timeout
          ? 'Timeout: el servidor de laboratorio no respondió a tiempo'
          : 'Error de conexión con el servidor de laboratorio. Comprueba el Mac mini.',
      });
    } finally {
      if (action !== 'health' && CLASSIC_ACTIONS.has(action)) {
        logRequest('syslab', action, res.statusCode, startedAt);
      }
    }
  };
};

const createSyslabProxySantiagoFunction = dependencies =>
  createLabSantiagoFunction(createSyslabProxySantiagoHandler(dependencies));

module.exports = { createSyslabProxySantiagoFunction, createSyslabProxySantiagoHandler };
