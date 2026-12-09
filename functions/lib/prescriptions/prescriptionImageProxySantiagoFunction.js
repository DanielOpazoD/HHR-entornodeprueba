const { PRESCRIPTION_STORAGE_READ_ROLES } = require('../auth/rolePredicates');
const {
  applySantiagoCors,
  authenticateSantiagoRequest,
  createRateLimiter,
  createSantiagoHttpFunction,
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
const PRESCRIPTION_STORAGE_PATH_PATTERN =
  /^prescriptions\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+$/;

/**
 * @typedef {FirebaseStorageLike | import('firebase-admin/storage').Storage} PrescriptionStorage
 */

/**
 * @typedef {{ ok: true; buffer: Buffer }
 *   | { ok: false; status: number; error: string }} DownloadStorageResult
 */

/**
 * @typedef {(
 *   input: Uint8Array,
 *   options: { width: number; quality: number }
 * ) => Promise<Buffer | Uint8Array>} ImageTransformerFn
 */

/**
 * @typedef {{
 *   verifyIdToken?: (
 *     token: string
 *   ) => Promise<import('../http/santiagoHttpBoundary').DecodedIdTokenLike>;
 *   resolveRoleForEmail?: ResolveRoleForEmailFn;
 *   getStorage?: () => PrescriptionStorage | null | undefined;
 *   downloadStorageFile?: (
 *     storagePath: string,
 *     options: { maxBytes: number; signal: AbortSignal }
 *   ) => Promise<DownloadStorageResult>;
 *   transformImage?: ImageTransformerFn;
 *   timeoutMs?: number;
 *   maxImageBytes?: number;
 *   isRateLimited?: (key: string, now?: number) => boolean;
 * }} PrescriptionImageProxyDeps
 */

/**
 * @param {unknown} value
 * @param {number} fallback
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
const parseBoundedNumber = (value, fallback, min, max) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
};

/**
 * @param {Uint8Array} bytes
 * @returns {'image/jpeg' | 'image/png' | 'image/webp' | null}
 */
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

/**
 * @param {string} objectPath
 * @returns {boolean}
 */
const hasUnsafeStorageObjectSegments = objectPath => {
  if (!objectPath || objectPath.includes('\\') || objectPath.includes('\0')) return true;
  if (objectPath.includes('//')) return true;
  return objectPath.split('/').some(segment => segment === '.' || segment === '..');
};

/**
 * @param {unknown} value
 * @returns {value is string}
 */
const isAllowedPrescriptionStoragePath = value => {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_STORAGE_PATH_LENGTH) return false;
  if (trimmed.includes('?') || trimmed.includes('#')) return false;
  if (hasUnsafeStorageObjectSegments(trimmed)) return false;
  return PRESCRIPTION_STORAGE_PATH_PATTERN.test(trimmed);
};

/**
 * @param {Uint8Array} input
 * @param {{ width: number; quality: number }} options
 * @returns {Promise<Buffer>}
 */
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

/**
 * @param {(() => PrescriptionStorage | null | undefined) | undefined} getStorage
 * @param {string} storagePath
 * @param {{ maxBytes: number; signal?: AbortSignal }} options
 * @returns {Promise<DownloadStorageResult>}
 */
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
    const err = error && typeof error === 'object' ? /** @type {JsonRecord} */ (error) : undefined;
    const code = Number(err?.code ?? err?.status ?? 0);
    if (code === 404) {
      return { ok: false, status: 404, error: 'Imagen de receta no encontrada.' };
    }
    throw error;
  }

  if (typeof file.createReadStream !== 'function') {
    return { ok: false, status: 503, error: 'Almacenamiento de recetas no disponible.' };
  }
  const createReadStream = file.createReadStream.bind(file);

  return new Promise((resolve, reject) => {
    const stream = /** @type {import('node:stream').Readable} */ (createReadStream());
    /** @type {Buffer[]} */
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    /** @param {DownloadStorageResult} result */
    const finish = result => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };

    /** @param {unknown} error */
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

    stream.on(
      'data',
      /** @param {Buffer | Uint8Array | string} chunk */
      chunk => {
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
      }
    );

    stream.on('end', () => finish({ ok: true, buffer: Buffer.concat(chunks, totalBytes) }));
    stream.on(
      'error',
      /** @param {unknown} error */
      error => {
        if (settled) return;
        const err =
          error && typeof error === 'object' ? /** @type {JsonRecord} */ (error) : undefined;
        const code = Number(err?.code ?? err?.status ?? 0);
        if (code === 404) {
          finish({ ok: false, status: 404, error: 'Imagen de receta no encontrada.' });
          return;
        }
        fail(error);
      }
    );
  });
};

/**
 * @param {import('../http/santiagoHttpBoundary').SantiagoHttpResponse} res
 * @param {Buffer} boundedBytes
 * @param {{
 *   width: number;
 *   quality: number;
 *   transformImage: ImageTransformerFn;
 * }} options
 * @returns {Promise<unknown>}
 */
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

/**
 * @param {PrescriptionImageProxyDeps} [deps]
 * @returns {(
 *   req: import('../http/santiagoHttpBoundary').SantiagoHttpRequest,
 *   res: import('../http/santiagoHttpBoundary').SantiagoHttpResponse
 * ) => Promise<unknown>}
 */
const createPrescriptionImageProxySantiagoHandler = ({
  verifyIdToken = undefined,
  resolveRoleForEmail = undefined,
  getStorage = undefined,
  downloadStorageFile = undefined,
  transformImage = defaultTransformImage,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
  maxImageBytes = DEFAULT_MAX_IMAGE_BYTES,
  isRateLimited = createRateLimiter(RATE_LIMIT_MAX_PER_MINUTE, 60_000),
} = {}) => {
  /** @type {(storagePath: string, options: { maxBytes: number; signal: AbortSignal }) => Promise<DownloadStorageResult>} */
  const readStorageObject =
    downloadStorageFile ??
    ((storagePath, options) => downloadPrescriptionStorageObject(getStorage, storagePath, options));

  return async (req, res) => {
    const cors = applySantiagoCors(req, res, {
      methods: 'POST, OPTIONS',
      headers: 'Authorization, Content-Type',
      exposeHeaders: 'Retry-After, X-Prescription-Image-Optimization',
    });
    if (cors.handled) return undefined;

    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Método no permitido.' });
    }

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
  };
};

/**
 * @param {PrescriptionImageProxyDeps} [dependencies]
 */
const createPrescriptionImageProxySantiagoFunction = dependencies =>
  createSantiagoHttpFunction(createPrescriptionImageProxySantiagoHandler(dependencies), {
    options: {
      memory: '512MiB',
      concurrency: 4,
      maxInstances: 10,
      timeoutSeconds: 60,
    },
    fallbackError: 'No se pudo optimizar la imagen de receta.',
  });

module.exports = {
  PRESCRIPTION_STORAGE_READ_ROLES,
  createPrescriptionImageProxySantiagoFunction,
  createPrescriptionImageProxySantiagoHandler,
  detectPassthroughImageType,
  isAllowedPrescriptionStoragePath,
};
