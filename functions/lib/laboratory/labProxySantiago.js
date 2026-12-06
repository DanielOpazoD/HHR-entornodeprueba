const { createHash } = require('node:crypto');
const { info, warn } = require('firebase-functions/logger');
const { defineSecret } = require('firebase-functions/params');
const { onRequest } = require('firebase-functions/v2/https');
const { GENERAL_LOGIN_ROLES } = require('../auth/authConfig');
const {
  applySantiagoCors,
  authenticateSantiagoRequest,
  parseSantiagoJsonBody,
} = require('../http/santiagoHttpBoundary');
const { DEFAULT_HOSPITAL_ID, resolveFirebaseProjectId } = require('../runtime/runtimeConfig');

const proxyUrlSecret = defineSecret('SYSLAB_PROXY_URL');
const apiTokenSecret = defineSecret('SYSLAB_API_TOKEN');
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const MAX_REQUEST_BODY_BYTES = 65_536;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_LAB_LINK_LENGTH = 8192;
const RATE_WINDOW_MS = 60_000;
const RETRY_AFTER_SECONDS = String(RATE_WINDOW_MS / 1000);

const resolveLabProxyConfig = ({ rawUrl, token, allowLoopbackHttp = false }) => {
  try {
    const url = new URL(rawUrl);
    if (url.username || url.password || url.search || url.hash) return null;
    const local = allowLoopbackHttp && url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);
    if (!local && (url.protocol !== 'https:' || !token?.trim())) return null;
    return { baseUrl: url.href.replace(/\/+$/, ''), token };
  } catch {
    return null;
  }
};

const readLabProxyConfig = (allowLocalHttp = false) =>
  resolveLabProxyConfig({
    rawUrl: proxyUrlSecret.value(),
    token: apiTokenSecret.value(),
    allowLoopbackHttp: allowLocalHttp && process.env.FUNCTIONS_EMULATOR === 'true',
  });

const createLabProxyFetch =
  ({ baseUrl, token }, fetchImpl, timeoutMs) =>
  (path, init = {}) =>
    fetchImpl(`${baseUrl}${path}`, {
      ...init,
      headers: {
        ...init.headers,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'ngrok-skip-browser-warning': 'true',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });

const readLabResponse = async response => {
  if (Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!response.body) return Buffer.alloc(0);

  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, length);
      length += value.length;
      if (length > MAX_RESPONSE_BYTES) return null;
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
};

const readLabJson = async response => {
  const bytes = await readLabResponse(response);
  if (!bytes) throw new Error('Upstream laboratory response exceeded size limit.');
  return JSON.parse(bytes.toString('utf8'));
};

const isLabTimeout = error =>
  error instanceof Error &&
  (error.name === 'AbortError' ||
    error.name === 'TimeoutError' ||
    ('code' in error && error.code === 'ETIMEDOUT'));

const readLabQuery = req => {
  const url = req.originalUrl || req.url || '';
  const start = url.indexOf('?');
  return new URLSearchParams(start < 0 ? '' : url.slice(start + 1));
};

const isInvalidLabBody = req =>
  Buffer.isBuffer(req.body) ||
  (req.rawBody?.length ?? 0) > MAX_REQUEST_BODY_BYTES ||
  (typeof req.body === 'string' && Buffer.byteLength(req.body, 'utf8') > MAX_REQUEST_BODY_BYTES);

const parseLabJson = req => {
  if (isInvalidLabBody(req)) return { ok: false, error: 'Solicitud inválida.' };
  // Use the raw body when available so form encodings cannot pass as JSON.
  const body = Buffer.isBuffer(req.rawBody) ? req.rawBody.toString('utf8') : req.body;
  return parseSantiagoJsonBody({ body }, MAX_REQUEST_BODY_BYTES);
};

const applyLabCors = (req, res, corsOptions) => {
  res.set('Referrer-Policy', 'no-referrer');
  return applySantiagoCors(req, res, {
    methods: 'GET, POST, OPTIONS',
    headers: 'Authorization, Content-Type, Accept, X-User-Role',
    ...corsOptions,
  }).handled;
};

const authenticateLabRequest = (req, dependencies) =>
  authenticateSantiagoRequest(req, { ...dependencies, allowedRoles: GENERAL_LOGIN_ROLES });

const getLaboratoryOwner = ({ aud, sub }) => {
  if (typeof aud !== 'string' || !aud || typeof sub !== 'string' || !sub) return null;
  // Use the same establishment key as the previous proxies, including in existing jobs.
  const hospitalId = process.env.ACTIVE_HOSPITAL_ID || DEFAULT_HOSPITAL_ID;
  return createHash('sha256')
    .update(JSON.stringify([aud, sub, hospitalId]))
    .digest('hex');
};

const createLabRateLimiter = maxPerWindow => {
  const buckets = new Map();
  return (key, now = Date.now()) => {
    if (buckets.size > 500) {
      for (const [stored, timestamps] of buckets) {
        if (now - timestamps.at(-1) >= RATE_WINDOW_MS) buckets.delete(stored);
      }
    }
    const hits = (buckets.get(key) || []).filter(hit => now - hit < RATE_WINDOW_MS);
    hits.push(now);
    buckets.set(key, hits.slice(-maxPerWindow));
    return hits.length > maxPerWindow;
  };
};

// Express supplies the forwarding chain. Prefer the hop added closest to the runtime
// for anonymous connection requests so a leftmost caller-supplied address cannot reset the limit.
const resolveLabClientIp = req => req.ips?.at(-1) || req.ip || 'unknown';

const writeLabTelemetry = (service, operation, status, startedAt) => {
  const context = { action: operation };
  const details = {
    kind: 'function_invocation',
    service,
    operation,
    durationMs: Date.now() - startedAt,
    attempt: 1,
    totalAttempts: 1,
    status: status === 504 ? 'timeout' : status >= 500 ? 'failure' : 'success',
    context,
  };
  const log = status >= 500 ? warn : info;
  log('Laboratory proxy request', details);
};

const createLabSantiagoFunction = handler =>
  onRequest(
    {
      region: 'southamerica-west1',
      cors: false,
      invoker: 'public',
      serviceAccount: `${resolveFirebaseProjectId()}@appspot.gserviceaccount.com`,
      secrets: [proxyUrlSecret, apiTokenSecret],
      memory: '256MiB',
      cpu: 1,
      concurrency: 10,
      minInstances: 0,
      maxInstances: 5,
      timeoutSeconds: 60,
    },
    async (req, res) => {
      try {
        await handler(req, res);
      } catch {
        if (!res.headersSent) {
          res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
          res.status(500).json({ success: false, error: 'Error al consultar laboratorio.' });
        }
      }
    }
  );

module.exports = {
  MAX_LAB_LINK_LENGTH,
  RETRY_AFTER_SECONDS,
  applyLabCors,
  authenticateLabRequest,
  createLabProxyFetch,
  createLabRateLimiter,
  createLabSantiagoFunction,
  getLaboratoryOwner,
  isInvalidLabBody,
  isLabTimeout,
  parseLabJson,
  readLabJson,
  readLabProxyConfig,
  readLabQuery,
  readLabResponse,
  resolveLabClientIp,
  resolveLabProxyConfig,
  writeLabTelemetry,
};
