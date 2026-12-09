const { onRequest } = require('firebase-functions/v2/https');
const { normalizeEmail } = require('../auth/authEmailUtils');
const { resolveFirebaseProjectId } = require('../runtime/runtimeConfig');

// HHR's published sites and deploy previews (aligned with mmradDicomSantiagoFunction.js).
const ALLOWED_ORIGINS = new Set([
  'https://hhr-hospitalizados.app',
  'https://testinghhr.netlify.app',
  'https://hhr-entorno-prueba.netlify.app',
]);
const PREVIEW_ORIGIN =
  /^https:\/\/deploy-preview-[1-9]\d*--(?:testinghhr|hhr-entorno-prueba)\.netlify\.app$/;
const LOCAL_DEV_ORIGIN = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/;

const isOriginAllowed = origin => {
  if (!origin) return true;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  if (process.env.HHR_ALLOW_PREVIEW_FUNCTION_ORIGINS === 'true' && PREVIEW_ORIGIN.test(origin)) {
    return true;
  }
  return process.env.HHR_ALLOW_LOCAL_FUNCTION_ORIGINS === 'true' && LOCAL_DEV_ORIGIN.test(origin);
};

const createRateLimiter = (maxPerWindow = 60, windowMs = 60_000) => {
  const windows = new Map();
  return (key, now = Date.now()) => {
    for (const [stored, value] of windows) {
      if (now - value.start >= windowMs) windows.delete(stored);
    }
    const current = windows.get(key) ?? { start: now, count: 0 };
    current.count += 1;
    windows.set(key, current);
    return current.count > maxPerWindow;
  };
};

const applySantiagoCors = (
  req,
  res,
  {
    methods = 'POST, OPTIONS',
    headers = 'Authorization, Content-Type, Accept',
    exposeHeaders = 'Retry-After',
    allowOrigin = isOriginAllowed,
    originDeniedBody = { error: 'Origin not allowed' },
  } = {}
) => {
  const origin = typeof req.get === 'function' ? req.get('origin') : req.headers?.origin;
  res.set({
    Vary: 'Origin',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (origin && !allowOrigin(origin)) {
    res.status(403).json(originDeniedBody);
    return { handled: true, origin };
  }
  if (origin) {
    res.set({
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Expose-Headers': exposeHeaders,
    });
  }
  if (req.method === 'OPTIONS') {
    res.set({
      'Access-Control-Allow-Methods': methods,
      'Access-Control-Allow-Headers': headers,
      'Access-Control-Max-Age': '600',
    });
    res.status(204).end();
    return { handled: true, origin };
  }
  return { handled: false, origin };
};

const authenticateSantiagoRequest = async (
  req,
  {
    verifyIdToken,
    resolveRoleForEmail,
    allowedRoles,
    unauthenticatedMessage = 'Authentication required.',
    forbiddenMessage = 'Access denied.',
    unavailableMessage = 'No se pudo verificar el acceso. Reintenta.',
  }
) => {
  const rawAuth =
    typeof req.get === 'function' ? req.get('authorization') : req.headers?.authorization;
  const [scheme, token] = String(rawAuth || '')
    .trim()
    .split(/\s+/, 2);
  if (scheme !== 'Bearer' || !token) {
    return { ok: false, status: 401, error: unauthenticatedMessage };
  }

  let decoded;
  try {
    decoded = await verifyIdToken(token);
  } catch {
    return { ok: false, status: 401, error: unauthenticatedMessage };
  }

  const uid = typeof decoded?.uid === 'string' ? decoded.uid : String(decoded?.sub || '');
  const email = normalizeEmail(decoded?.email);
  if (!uid || !email) {
    return { ok: false, status: 403, error: forbiddenMessage };
  }

  let role;
  try {
    role = await resolveRoleForEmail(email, {
      auth: { uid, token: decoded },
    });
  } catch {
    return { ok: false, status: 503, error: unavailableMessage };
  }

  if (!role || (allowedRoles && !allowedRoles.has(role))) {
    return { ok: false, status: 403, error: forbiddenMessage };
  }

  return { ok: true, uid, email, role, token: decoded };
};

const parseSantiagoJsonBody = (req, maxBytes = 256_000) => {
  const rawLength = Buffer.isBuffer(req.rawBody) ? req.rawBody.length : 0;
  if (rawLength > maxBytes) {
    return { ok: false, status: 413, error: 'Solicitud demasiado grande.' };
  }
  const body = req.body;
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    return { ok: true, value: body };
  }
  if (typeof body === 'string') {
    if (Buffer.byteLength(body, 'utf8') > maxBytes) {
      return { ok: false, status: 413, error: 'Solicitud demasiado grande.' };
    }
    try {
      const parsed = JSON.parse(body);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { ok: true, value: parsed };
      }
    } catch {
      return { ok: false, status: 400, error: 'JSON inválido en la solicitud.' };
    }
  }
  return { ok: false, status: 400, error: 'Se requiere un cuerpo JSON válido.' };
};

const resolveRequestClientKey = (req, uid) => {
  if (uid) return `uid:${uid}`;
  const forwarded =
    typeof req.get === 'function' ? req.get('x-forwarded-for') : req.headers?.['x-forwarded-for'];
  const firstIp = (String(forwarded || req.ip || 'unknown').split(',')[0] ?? '').trim();
  return `ip:${firstIp || 'unknown'}`;
};

const readResponseWithinLimit = async (response, maxBytes) => {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel?.().catch(() => undefined);
    return null;
  }
  if (!response.body || typeof response.body.getReader !== 'function') {
    if (typeof response.arrayBuffer !== 'function') {
      return Buffer.alloc(0);
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    return buffer.length > maxBytes ? null : buffer;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  let completed = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        completed = true;
        break;
      }
      length += value.length;
      if (length > maxBytes) {
        return null;
      }
      chunks.push(value);
    }
  } finally {
    if (!completed) {
      await reader.cancel().catch(() => undefined);
    }
    reader.releaseLock();
  }
  return Buffer.concat(chunks, length);
};

/**
 * Shared Gen 2 HTTPS wrapper for Santiago (`southamerica-west1`) functions.
 * Applies standard region/invoker/service-account defaults and catches unhandled handler throws.
 *
 * @param {(req: any, res: any) => Promise<any> | any} handler
 * @param {{
 *   options?: Record<string, unknown>,
 *   fallbackError?: string,
 *   onUnhandledError?: (res: any) => void,
 * }} [config]
 */
const createSantiagoHttpFunction = (
  handler,
  { options = {}, fallbackError = 'Request failed.', onUnhandledError } = {}
) =>
  onRequest(
    {
      region: 'southamerica-west1',
      invoker: 'public',
      serviceAccount: `${resolveFirebaseProjectId()}@appspot.gserviceaccount.com`,
      cpu: 1,
      minInstances: 0,
      ...options,
    },
    async (req, res) => {
      try {
        await handler(req, res);
      } catch {
        if (!res.headersSent) {
          if (onUnhandledError) {
            onUnhandledError(res);
          } else {
            res.status(500).json({ error: fallbackError });
          }
        }
      }
    }
  );

module.exports = {
  ALLOWED_ORIGINS,
  applySantiagoCors,
  authenticateSantiagoRequest,
  createRateLimiter,
  createSantiagoHttpFunction,
  isOriginAllowed,
  parseSantiagoJsonBody,
  readResponseWithinLimit,
  resolveRequestClientKey,
};
