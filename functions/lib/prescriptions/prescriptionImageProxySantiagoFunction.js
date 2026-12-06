const { onRequest } = require('firebase-functions/v2/https');
const { resolveFirebaseProjectId } = require('../runtime/runtimeConfig');
const {
  applySantiagoCors,
  createRateLimiter,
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
const FIREBASE_STORAGE_OBJECT_PATH = /^\/v0\/b\/([^/]+)\/o\/([^/]+)$/;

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

const createPrescriptionImageProxySantiagoHandler = ({
  fetchImpl = (url, init) => fetch(url, init),
  transformImage = defaultTransformImage,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
  maxImageBytes = DEFAULT_MAX_IMAGE_BYTES,
  isRateLimited = createRateLimiter(RATE_LIMIT_MAX_PER_MINUTE, 60_000),
  env = process.env,
} = {}) => {
  return async (req, res) => {
    const cors = applySantiagoCors(req, res, {
      methods: 'GET, OPTIONS',
      headers: 'Content-Type',
    });
    if (cors.handled) return undefined;
    if (cors.origin) {
      res.set('Access-Control-Expose-Headers', 'Retry-After, X-Prescription-Image-Optimization');
    }

    if (req.method !== 'GET') {
      return res.status(405).json({ error: 'Method not allowed' });
    }

    if (isRateLimited(`prescription-image:${resolveRequestClientKey(req)}`)) {
      res.set('Retry-After', '60');
      return res.status(429).json({
        error: 'Demasiadas solicitudes. Intente nuevamente en un minuto.',
      });
    }

    const params = readQueryParams(req);
    const sourceUrl = params.get('url') ?? '';
    if (!isAllowedPrescriptionImageSource(sourceUrl, env)) {
      return res.status(400).json({ error: 'Invalid prescription image source.' });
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
        return res.status(502).json({ error: `Image source responded with ${upstream.status}.` });
      }

      const boundedBytes = await readResponseWithinLimit(upstream, maxImageBytes);
      if (!boundedBytes) {
        return res.status(413).json({
          error: 'La imagen de receta supera el tamaño máximo permitido.',
        });
      }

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
          return res.status(415).json({ error: 'Unsupported prescription image type.' });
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
  createPrescriptionImageProxySantiagoFunction,
  createPrescriptionImageProxySantiagoHandler,
  detectPassthroughImageType,
  isAllowedPrescriptionImageSource,
};
