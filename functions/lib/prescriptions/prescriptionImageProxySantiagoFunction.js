const { onRequest } = require('firebase-functions/v2/https');
const { resolveFirebaseProjectId } = require('../runtime/runtimeConfig');
const { PRESCRIPTION_STORAGE_READ_ROLES } = require('../auth/rolePredicates');
const {
  applySantiagoCors,
  authenticateSantiagoRequest,
  createRateLimiter,
  parseSantiagoJsonBody,
  resolveRequestClientKey,
} = require('../http/santiagoHttpBoundary');

const MIN_WIDTH = 360;
const MAX_WIDTH = 1200;
const MIN_QUALITY = 40;
const MAX_QUALITY = 80;
const DEFAULT_FETCH_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_SHARP_INPUT_PIXELS = 40_000_000;
const RATE_LIMIT_MAX_PER_MINUTE = 120;
const MAX_POST_BODY_BYTES = 4_096;
const MAX_STORAGE_PATH_LENGTH = 512;
const FIREBASE_STORAGE_OBJECT_PATH = /^\/v0\/b\/([^/]+)\/o\/([^/]+)$/;
const PRESCRIPTION_STORAGE_PATH_PATTERN =
  /^prescriptions\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+$/;

const parseBoundedNumber = (value, fallback, min, max) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
};

const detectPassthroughImageType = bytes => {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
};

const decodePathSegment = value => {
  if (!value) return '';
  try {
    return decodeURIComponent(value);
  } catch {
    return '';
  }
};

const resolveAllowedStorageBuckets = (env = process.env) => {
  const projectId = String(
    env.GCLOUD_PROJECT ||
      env.GCP_PROJECT ||
      env.VITE_FIREBASE_PROJECT_ID ||
      resolveFirebaseProjectId()
  ).trim();
  return [
    String(env.VITE_FIREBASE_STORAGE_BUCKET || '').trim(),
    projectId ? `${projectId}.firebasestorage.app` : '',
    projectId ? `${projectId}.appspot.com` : '',
  ].filter(Boolean);
};

const hasUnsafeStorageObjectSegments = objectPath => {
  if (!objectPath || objectPath.includes('\\') || objectPath.includes('\0')) return true;
  if (objectPath.includes('//')) return true;
  return objectPath.split('/').some(segment => segment === '.' || segment === '..');
};

const isAllowedPrescriptionStoragePath = value => {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_STORAGE_PATH_LENGTH) return false;
  if (trimmed.includes('?') || trimmed.includes('#')) return false;
  if (hasUnsafeStorageObjectSegments(trimmed)) return false;
  return PRESCRIPTION_STORAGE_PATH_PATTERN.test(trimmed);
};

const isAllowedFirebasePrescriptionUrl = (urlValue, env = process.env) => {
  let sourceUrl;
  try {
    sourceUrl = new URL(urlValue);
  } catch {
    return false;
  }
  if (sourceUrl.protocol !== 'https:') return false;
  if (sourceUrl.hostname !== 'firebasestorage.googleapis.com') return false;
  if (sourceUrl.username || sourceUrl.password || sourceUrl.port) return false;
  if (sourceUrl.searchParams.get('alt') !== 'media') return false;

  const match = sourceUrl.pathname.match(FIREBASE_STORAGE_OBJECT_PATH);
  if (!match) return false;

  const bucket = decodePathSegment(match[1]);
  const objectPath = decodePathSegment(match[2]);
  if (!resolveAllowedStorageBuckets(env).includes(bucket)) return false;
  if (!objectPath.startsWith('prescriptions/') || hasUnsafeStorageObjectSegments(objectPath)) {
    return false;
  }
  return true;
};

const isAllowedLocalFixtureUrl = (urlValue, env = process.env) => {
  if (env.HHR_ALLOW_PRESCRIPTION_IMAGE_PROXY_FIXTURE !== 'true') return false;
  let sourceUrl;
  try {
    sourceUrl = new URL(urlValue);
  } catch {
    return false;
  }
  if (sourceUrl.protocol !== 'http:') return false;
  return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(sourceUrl.hostname);
};

const isAllowedPrescriptionImageSource = (urlValue, env = process.env) =>
  isAllowedFirebasePrescriptionUrl(urlValue, env) || isAllowedLocalFixtureUrl(urlValue, env);

const readResponseWithinLimit = async (response, maxBytes) => {
  const contentLength = Number(response.headers.get('content-length') || 0);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!response.body || typeof response.body.getReader !== 'function') {
    const buffer = Buffer.from(await response.arrayBuffer());
    return buffer.length > maxBytes ? null : buffer;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.length;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, totalBytes);
};

const defaultTransformImage = async (input, options) => {
  const sharpModule = require('sharp');
  const sharp = /** @type {any} */ (sharpModule.default || sharpModule);
  return sharp(input, {
    failOn: 'none',
    limitInputPixels: MAX_SHARP_INPUT_PIXELS,
    sequentialRead: true,
  })
    .rotate()
    .resize({ width: options.width, withoutEnlargement: true })
    .jpeg({ quality: options.quality, mozjpeg: true })
    .toBuffer();
};

const readQueryParams = req => {
  if (typeof req.url === 'string' && req.url.includes('?')) {
    return new URLSearchParams(req.url.slice(req.url.indexOf('?') + 1));
  }
  const params = new URLSearchParams();
  if (req.query && typeof req.query === 'object') {
    for (const [key, value] of Object.entries(req.query)) {
      if (typeof value === 'string') params.set(key, value);
    }
  }
  return params;
};

const downloadPrescriptionStorageObject = async (getStorage, storagePath, { maxBytes, signal }) => {
  const storage = typeof getStorage === 'function' ? getStorage() : null;
  if (!storage || typeof storage.bucket !== 'function') {
    return { ok: false, status: 503, error: 'Almacenamiento de recetas no disponible.' };
  }

  const file = storage.bucket().file(storagePath);
  try {
    const [metadata] = await file.getMetadata();
    const declaredSize = Number(metadata?.size || 0);
    if (Number.isFinite(declaredSize) && declaredSize > maxBytes) {
      return {
        ok: false,
        status: 413,
        error: 'La imagen de receta supera el tamaño máximo permitido.',
      };
    }
  } catch (error) {
    const err = /** @type {any} */ (error);
    const code = Number(err?.code ?? err?.status ?? 0);
    if (code === 404) {
      return { ok: false, status: 404, error: 'Imagen de receta no encontrada.' };
    }
    throw error;
  }

  return new Promise((resolve, reject) => {
    const stream = file.createReadStream();
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    const finish = result => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };

    const fail = error => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      reject(error);
    };

    const onAbort = () => {
      stream.destroy();
      finish({
        ok: false,
        status: 504,
        error: 'Tiempo de espera agotado al descargar la imagen de receta.',
      });
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    stream.on('data', chunk => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        stream.destroy();
        finish({
          ok: false,
          status: 413,
          error: 'La imagen de receta supera el tamaño máximo permitido.',
        });
        return;
      }
      chunks.push(buf);
    });

    stream.on('end', () => finish({ ok: true, buffer: Buffer.concat(chunks, totalBytes) }));
    stream.on('error', error => {
      if (settled) return;
      const code = Number(error?.code ?? error?.status ?? 0);
      if (code === 404) {
        finish({ ok: false, status: 404, error: 'Imagen de receta no encontrada.' });
        return;
      }
      fail(error);
    });
  });
};

const sendOptimizedPrescriptionImage = async (
  res,
  boundedBytes,
  { width, quality, transformImage }
) => {
  const bytes = new Uint8Array(
    boundedBytes.buffer,
    boundedBytes.byteOffset,
    boundedBytes.byteLength
  );
  let transformed = boundedBytes;
  let contentType = 'image/jpeg';
  let optimizationStatus = 'fallback';

  try {
    const result = await transformImage(bytes, { width, quality });
    transformed = Buffer.isBuffer(result) ? result : Buffer.from(result);
    contentType = 'image/jpeg';
    optimizationStatus = 'optimized';
  } catch {
    const detectedType = detectPassthroughImageType(bytes);
    if (!detectedType) {
      return res.status(415).json({ error: 'Tipo de imagen de receta no admitido.' });
    }
    contentType = detectedType;
  }

  res.status(200).set({
    'Content-Type': contentType,
    'Content-Length': String(transformed.length),
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Content-Type-Options': 'nosniff',
    'X-Prescription-Image-Optimization': optimizationStatus,
  });
  return res.end(transformed);
};

/** @param {any} [deps] */
const createPrescriptionImageProxySantiagoHandler = ({
  verifyIdToken = undefined,
  resolveRoleForEmail = undefined,
  getStorage = undefined,
  downloadStorageFile = undefined,
  fetchImpl = (url, init) => fetch(url, init),
  transformImage = defaultTransformImage,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
  maxImageBytes = DEFAULT_MAX_IMAGE_BYTES,
  isRateLimited = createRateLimiter(RATE_LIMIT_MAX_PER_MINUTE, 60_000),
  env = process.env,
} = {}) => {
  const readStorageObject =
    downloadStorageFile ??
    ((storagePath, options) => downloadPrescriptionStorageObject(getStorage, storagePath, options));

  return async (req, res) => {
    const cors = applySantiagoCors(req, res, {
      methods: 'GET, POST, OPTIONS',
      headers: 'Authorization, Content-Type',
      exposeHeaders: 'Retry-After, X-Prescription-Image-Optimization',
    });
    if (cors.handled) return undefined;

    if (req.method === 'POST') {
      if (typeof verifyIdToken !== 'function' || typeof resolveRoleForEmail !== 'function') {
        return res.status(503).json({ error: 'Autenticación no disponible para este servicio.' });
      }
      const auth = await authenticateSantiagoRequest(req, {
        verifyIdToken,
        resolveRoleForEmail,
        allowedRoles: PRESCRIPTION_STORAGE_READ_ROLES,
        unauthenticatedMessage: 'Autenticación requerida para optimizar recetas.',
        forbiddenMessage: 'Tu cuenta no tiene permisos para leer imágenes de recetas.',
        unavailableMessage: 'No se pudo verificar el acceso a recetas. Reintenta.',
      });
      if (!auth.ok) {
        return res.status(auth.status).json({ error: auth.error });
      }

      if (isRateLimited(`prescription-image:${resolveRequestClientKey(req, auth.uid)}`)) {
        res.set('Retry-After', '60');
        return res.status(429).json({
          error: 'Demasiadas solicitudes. Intente nuevamente en un minuto.',
        });
      }

      const parsedBody = parseSantiagoJsonBody(req, MAX_POST_BODY_BYTES);
      if (!parsedBody.ok) {
        return res.status(parsedBody.status).json({ error: parsedBody.error });
      }
      const rawPath = parsedBody.value.storagePath;
      if (!isAllowedPrescriptionStoragePath(rawPath)) {
        return res.status(400).json({ error: 'Ruta de imagen de receta inválida.' });
      }
      const storagePath = rawPath.trim();
      const width = parseBoundedNumber(
        parsedBody.value.width ?? parsedBody.value.maxWidth,
        760,
        MIN_WIDTH,
        MAX_WIDTH
      );
      const quality = parseBoundedNumber(parsedBody.value.quality, 58, MIN_QUALITY, MAX_QUALITY);

      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const downloaded = await readStorageObject(storagePath, {
          maxBytes: maxImageBytes,
          signal: controller.signal,
        });
        if (!downloaded.ok) {
          return res.status(downloaded.status).json({ error: downloaded.error });
        }
        return await sendOptimizedPrescriptionImage(res, downloaded.buffer, {
          width,
          quality,
          transformImage,
        });
      } catch {
        if (controller.signal.aborted) {
          return res.status(504).json({
            error: 'Tiempo de espera agotado al descargar la imagen de receta.',
          });
        }
        return res.status(502).json({ error: 'No se pudo optimizar la imagen de receta.' });
      } finally {
        clearTimeout(timeoutHandle);
      }
    }

    if (req.method !== 'GET') {
      return res.status(405).json({ error: 'Método no permitido.' });
    }

    // Legacy GET ?url= path kept strictly for backwards compatibility while Netlify production
    // remains locked at 61ce75e8d; retire once production deploys the authenticated POST client.
    if (isRateLimited(`prescription-image:${resolveRequestClientKey(req)}`)) {
      res.set('Retry-After', '60');
      return res.status(429).json({
        error: 'Demasiadas solicitudes. Intente nuevamente en un minuto.',
      });
    }

    const params = readQueryParams(req);
    const sourceUrl = params.get('url') ?? '';
    if (!isAllowedPrescriptionImageSource(sourceUrl, env)) {
      return res.status(400).json({ error: 'Origen de imagen de receta inválido.' });
    }

    const width = parseBoundedNumber(params.get('w'), 760, MIN_WIDTH, MAX_WIDTH);
    const quality = parseBoundedNumber(params.get('q'), 58, MIN_QUALITY, MAX_QUALITY);
    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const upstream = await fetchImpl(sourceUrl, {
        signal: controller.signal,
        redirect: 'error',
      });
      if (!upstream.ok) {
        return res.status(502).json({
          error: `El origen de la imagen respondió con estado ${upstream.status}.`,
        });
      }

      const boundedBytes = await readResponseWithinLimit(upstream, maxImageBytes);
      if (!boundedBytes) {
        return res.status(413).json({
          error: 'La imagen de receta supera el tamaño máximo permitido.',
        });
      }

      return await sendOptimizedPrescriptionImage(res, boundedBytes, {
        width,
        quality,
        transformImage,
      });
    } catch {
      if (controller.signal.aborted) {
        return res.status(504).json({
          error: 'Tiempo de espera agotado al descargar la imagen de receta.',
        });
      }
      return res.status(502).json({ error: 'No se pudo optimizar la imagen de receta.' });
    } finally {
      clearTimeout(timeoutHandle);
    }
  };
};

const createPrescriptionImageProxySantiagoFunction = dependencies => {
  const handler = createPrescriptionImageProxySantiagoHandler(dependencies);
  return onRequest(
    {
      region: 'southamerica-west1',
      invoker: 'public',
      serviceAccount: `${resolveFirebaseProjectId()}@appspot.gserviceaccount.com`,
      memory: '512MiB',
      cpu: 1,
      concurrency: 4,
      minInstances: 0,
      maxInstances: 10,
      timeoutSeconds: 60,
    },
    async (req, res) => {
      try {
        await handler(req, res);
      } catch {
        if (!res.headersSent) {
          res.status(500).json({ error: 'No se pudo optimizar la imagen de receta.' });
        }
      }
    }
  );
};

module.exports = {
  PRESCRIPTION_STORAGE_READ_ROLES,
  createPrescriptionImageProxySantiagoFunction,
  createPrescriptionImageProxySantiagoHandler,
  detectPassthroughImageType,
  isAllowedPrescriptionImageSource,
  isAllowedPrescriptionStoragePath,
};
