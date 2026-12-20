const { onRequest } = require('firebase-functions/v2/https');
const { normalizeEmail } = require('../auth/authEmailUtils');
const { resolveFirebaseProjectId } = require('../runtime/runtimeConfig');
const { extractTrustedClientIp } = require('./trustedClientIp');

// HHR's published sites and deploy previews (aligned with mmradDicomSantiagoFunction.js).
const ALLOWED_ORIGINS = new Set([
  'https://hhr-hospitalizados.app',
  'https://testinghhr.netlify.app',
  'https://hhr-entorno-prueba.netlify.app',
]);
const PREVIEW_ORIGIN =
  /^https:\/\/deploy-preview-[1-9]\d*--(?:testinghhr|hhr-entorno-prueba)\.netlify\.app$/;
const LOCAL_DEV_ORIGIN = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/;

/**
 * @typedef {{
 *   method?: string;
 *   url?: string;
 *   originalUrl?: string;
 *   query?: Record<string, unknown>;
 *   ip?: string;
 *   headers?: Record<string, string | string[] | undefined>;
 *   body?: unknown;
 *   rawBody?: unknown;
 *   get?(headerName: string): string | string[] | undefined;
 *   header?(headerName: string): string | string[] | undefined;
 *   socket?: { remoteAddress?: string };
 *   connection?: { remoteAddress?: string };
 * }} SantiagoHttpRequest
 */

/**
 * @typedef {{
 *   headersSent?: boolean;
 *   status(code: number): SantiagoHttpResponse;
 *   type(contentType: string): SantiagoHttpResponse;
 *   json(body: unknown): unknown;
 *   send(body?: unknown): unknown;
 *   set(field: string, value: string): SantiagoHttpResponse;
 *   set(fields: Record<string, string>): SantiagoHttpResponse;
 *   setHeader?(field: string, value: string | string[]): void;
 *   end(chunk?: unknown): unknown;
 * }} SantiagoHttpResponse
 */

/**
 * @typedef {FirebaseAuthTokenLike & {
 *   uid?: string;
 *   sub?: string;
 *   aud?: string;
 * }} DecodedIdTokenLike
 */

/**
 * @typedef {{
 *   ok: false;
 *   status: 401 | 403 | 503;
 *   error: string;
 * } | {
 *   ok: true;
 *   uid: string;
 *   email: string;
 *   role: string;
 *   token: DecodedIdTokenLike;
 * }} SantiagoAuthResult
 */

/**
 * @typedef {Parameters<Parameters<typeof onRequest>[0]>[1]} SantiagoExpressResponse
 */

/**
 * @typedef {{
 *   headers?: { get?(name: string): string | null | undefined };
 *   body?: {
 *     cancel?(): Promise<unknown>;
 *     getReader?(): {
 *       read(): Promise<{ done: true; value?: Uint8Array } | { done: false; value: Uint8Array }>;
 *       cancel(): Promise<unknown>;
 *       releaseLock(): void;
 *     };
 *   } | null;
 *   arrayBuffer?(): Promise<ArrayBuffer>;
 *   text?(): Promise<string>;
 * }} FetchResponseLike
 */

/**
 * Resolves the canonical CORS origin list shared by Santiago HTTP and Callable functions.
 * Deploy previews stay blocked unless `HHR_ALLOW_PREVIEW_FUNCTION_ORIGINS === 'true'`;
 * local dev origins are enabled in the Firebase Emulator or when explicitly opted in.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Array<string | RegExp>}
 */
const resolveAllowedCorsOrigins = (env = process.env) => {
  /** @type {Array<string | RegExp>} */
  const origins = [...ALLOWED_ORIGINS];
  if (env.HHR_ALLOW_PREVIEW_FUNCTION_ORIGINS === 'true') {
    origins.push(PREVIEW_ORIGIN);
  }
  if (env.HHR_ALLOW_LOCAL_FUNCTION_ORIGINS === 'true' || env.FUNCTIONS_EMULATOR === 'true') {
    origins.push(LOCAL_DEV_ORIGIN);
  }
  return origins;
};

/**
 * @param {string | null | undefined} origin
 * @returns {boolean}
 */
const isOriginAllowed = origin => {
  if (!origin) return true;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  if (process.env.HHR_ALLOW_PREVIEW_FUNCTION_ORIGINS === 'true' && PREVIEW_ORIGIN.test(origin)) {
    return true;
  }
  return (
    (process.env.HHR_ALLOW_LOCAL_FUNCTION_ORIGINS === 'true' ||
      process.env.FUNCTIONS_EMULATOR === 'true') &&
    LOCAL_DEV_ORIGIN.test(origin)
  );
};

/**
 * @param {number} [maxPerWindow]
 * @param {number} [windowMs]
 * @returns {(key: string, now?: number) => boolean}
 */
const createRateLimiter = (maxPerWindow = 60, windowMs = 60_000) => {
  /** @type {Map<string, { start: number; count: number }>} */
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

/**
 * @param {number} [maxPerWindow]
 * @param {number} [windowMs]
 * @returns {(key: string, now?: number) => boolean}
 */
const createSlidingRateLimiter = (maxPerWindow = 60, windowMs = 60_000) => {
  /** @type {Map<string, number[]>} */
  const buckets = new Map();
  return (key, now = Date.now()) => {
    if (buckets.size > 500) {
      for (const [stored, timestamps] of buckets) {
        const latest = timestamps.at(-1);
        if (latest === undefined || now - latest >= windowMs) buckets.delete(stored);
      }
    }
    const hits = (buckets.get(key) || []).filter(hit => now - hit < windowMs);
    hits.push(now);
    buckets.set(key, hits.slice(-maxPerWindow));
    return hits.length > maxPerWindow;
  };
};

/**
 * @param {SantiagoHttpRequest} req
 * @returns {URLSearchParams}
 */
const readQueryParams = req => {
  const rawUrl =
    typeof req.originalUrl === 'string'
      ? req.originalUrl
      : typeof req.url === 'string'
        ? req.url
        : '';
  const queryStart = rawUrl.indexOf('?');
  if (queryStart >= 0) {
    return new URLSearchParams(rawUrl.slice(queryStart + 1));
  }
  const params = new URLSearchParams();
  if (req.query && typeof req.query === 'object') {
    for (const [key, value] of Object.entries(req.query)) {
      if (typeof value === 'string') params.set(key, value);
    }
  }
  return params;
};

/**
 * @param {SantiagoHttpRequest} req
 * @param {SantiagoHttpResponse} res
 * @param {{
 *   methods?: string;
 *   headers?: string;
 *   exposeHeaders?: string;
 *   allowOrigin?: (origin: string) => boolean;
 *   originDeniedBody?: unknown;
 * }} [options]
 * @returns {{ handled: boolean; origin: string | undefined }}
 */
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
  const rawOrigin = typeof req.get === 'function' ? req.get('origin') : req.headers?.origin;
  const origin = typeof rawOrigin === 'string' ? rawOrigin : undefined;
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

/**
 * @template {DecodedIdTokenLike} [T=DecodedIdTokenLike & { aud: string | undefined; sub: string | undefined }]
 * @param {SantiagoHttpRequest} req
 * @param {{
 *   verifyIdToken: (token: string) => Promise<T>;
 *   resolveRoleForEmail: ResolveRoleForEmailFn;
 *   allowedRoles?: ReadonlySet<string>;
 *   unauthenticatedMessage?: string;
 *   forbiddenMessage?: string;
 *   unavailableMessage?: string;
 * }} options
 * @returns {Promise<
 *   | { ok: false; status: 401 | 403 | 503; error: string }
 *   | { ok: true; uid: string; email: string; role: string; token: T }
 * >}
 */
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

  if (!role || role === 'unauthorized' || (allowedRoles && !allowedRoles.has(role))) {
    return { ok: false, status: 403, error: forbiddenMessage };
  }

  return { ok: true, uid, email, role, token: decoded };
};

/**
 * @param {SantiagoHttpRequest} req
 * @param {number} [maxBytes]
 */
const parseSantiagoJsonBody = (req, maxBytes = 256_000) => {
  const rawLength = Buffer.isBuffer(req.rawBody) ? req.rawBody.length : 0;
  if (rawLength > maxBytes) {
    return {
      ok: /** @type {false} */ (false),
      status: /** @type {413} */ (413),
      error: 'Solicitud demasiado grande.',
    };
  }
  const body = req.body;
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    return { ok: /** @type {true} */ (true), value: /** @type {any} */ (body) };
  }
  if (typeof body === 'string') {
    if (Buffer.byteLength(body, 'utf8') > maxBytes) {
      return {
        ok: /** @type {false} */ (false),
        status: /** @type {413} */ (413),
        error: 'Solicitud demasiado grande.',
      };
    }
    try {
      const parsed = JSON.parse(body);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { ok: /** @type {true} */ (true), value: parsed };
      }
    } catch {
      return {
        ok: /** @type {false} */ (false),
        status: /** @type {400} */ (400),
        error: 'JSON inválido en la solicitud.',
      };
    }
  }
  return {
    ok: /** @type {false} */ (false),
    status: /** @type {400} */ (400),
    error: 'Se requiere un cuerpo JSON válido.',
  };
};

/**
 * @param {SantiagoHttpRequest} req
 * @param {string | null | undefined} [uid]
 * @returns {string}
 */
const resolveRequestClientKey = (req, uid) => {
  if (uid) return `uid:${uid}`;
  const trustedIp = extractTrustedClientIp(req);
  return `ip:${trustedIp || 'unknown'}`;
};

/**
 * @param {FetchResponseLike} response
 * @param {number} maxBytes
 * @returns {Promise<Buffer | null>}
 */
const readResponseWithinLimit = async (response, maxBytes) => {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel?.().catch(() => undefined);
    return null;
  }
  if (!response.body || typeof response.body.getReader !== 'function') {
    if (typeof response.arrayBuffer === 'function') {
      const buffer = Buffer.from(await response.arrayBuffer());
      return buffer.length > maxBytes ? null : buffer;
    }
    if (typeof response.text === 'function') {
      const buffer = Buffer.from(await response.text(), 'utf8');
      return buffer.length > maxBytes ? null : buffer;
    }
    return Buffer.alloc(0);
  }
  const reader = response.body.getReader();
  /** @type {Uint8Array[]} */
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
 * @param {(req: SantiagoHttpRequest, res: SantiagoHttpResponse) => Promise<unknown> | unknown} handler
 * @param {{
 *   options?: import('firebase-functions/v2/https').HttpsOptions,
 *   fallbackError?: string,
 *   onUnhandledError?: (res: SantiagoExpressResponse) => void,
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
  createSlidingRateLimiter,
  isOriginAllowed,
  parseSantiagoJsonBody,
  readQueryParams,
  readResponseWithinLimit,
  resolveAllowedCorsOrigins,
  resolveRequestClientKey,
};
