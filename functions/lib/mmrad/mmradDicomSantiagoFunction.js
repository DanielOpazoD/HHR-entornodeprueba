const crypto = require('node:crypto');
const { normalizeEmail } = require('../auth/authEmailUtils');
const { MMRAD_ALLOWED_ROLES, canAccessMmradRole } = require('../auth/rolePredicates');
const {
  ALLOWED_ORIGINS,
  applySantiagoCors,
  createRateLimiter,
  createSantiagoHttpFunction,
  readResponseWithinLimit,
} = require('../http/santiagoHttpBoundary');
const {
  InstanceTicketExpiredError,
  MMRAD_VIEWER,
  UNIVERSITAS_ORIGIN,
  instanceWadoUrl,
  universitasInstanceRequest,
  verifyInstanceTicket,
} = require('./mmradInstanceAccess');
const {
  isUniversitasLink,
  loadUniversitasManifest,
  loadVendorStudyMetadata,
  normalizeUniversitasStudy,
  normalizeVendorStudy,
} = require('./mmradDicomMetadata');
const {
  isSameRutWithOtherVerifier,
  isValidRut,
  normalizeDicomPatientId,
} = require('./mmradRutSupport');
const { BoundedResponseTooLargeError, normalizeMmradUrl } = require('./mmradSession');

/**
 * Unified MMRAD DICOM endpoint in Santiago (southamerica-west1, colocated in Chile with
 * ris.mmrad.cl and visorammym.mmrad.cl). Serves study metadata (Universitas + legacy WADO
 * fallback) and original DICOM files up to 30 MB directly, replacing the 3.5 MB Netlify split.
 */
const MAX_ORIGINAL_BYTES = 30_000_000;
const UPSTREAM_TIMEOUT_MS = 60_000;
const MAX_REQUEST_BYTES = 6000;
const ROLE_CACHE_TTL_MS = 45_000;
const ROLE_CACHE_MAX_ENTRIES = 500;
const TRANSIENT_UPSTREAM = new Set([408, 429, 500, 502, 503, 504]);

const readBoundedBody = async (response, limit) => {
  if (!response.body) throw new Error('MMRAD no entregó el original.');
  const buffer = await readResponseWithinLimit(response, limit);
  if (!buffer) throw new BoundedResponseTooLargeError();
  return buffer;
};

const retryAfterSeconds = value => {
  if (!value) return 0;
  const seconds = /^\d+$/.test(value)
    ? Number(value)
    : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
};

const createMmradDicomSantiagoHandler = ({
  verifyIdToken,
  verifyIdTokenFast = verifyIdToken,
  resolveRoleForEmail,
  fetchImpl = (url, init) => fetch(url, init),
  isRateLimited = createRateLimiter(1500, 60_000),
  isMetadataRateLimited = createRateLimiter(10, 60_000),
  loadUniversitas = loadUniversitasManifest,
  loadVendorMetadata = loadVendorStudyMetadata,
  roleCacheTtlMs = ROLE_CACHE_TTL_MS,
  now = Date.now,
}) => {
  const authorizedRoleCache = new Map();

  const hasFreshAuthorizedRole = (cacheKey, timestamp) => {
    const expiresAt = authorizedRoleCache.get(cacheKey);
    if (typeof expiresAt !== 'number') return false;
    if (expiresAt <= timestamp) {
      authorizedRoleCache.delete(cacheKey);
      return false;
    }
    return true;
  };

  const rememberAuthorizedRole = (cacheKey, timestamp) => {
    if (authorizedRoleCache.size >= ROLE_CACHE_MAX_ENTRIES) {
      for (const [key, expiresAt] of authorizedRoleCache) {
        if (expiresAt <= timestamp) authorizedRoleCache.delete(key);
      }
      if (authorizedRoleCache.size >= ROLE_CACHE_MAX_ENTRIES) {
        authorizedRoleCache.clear();
      }
    }
    authorizedRoleCache.set(cacheKey, timestamp + roleCacheTtlMs);
  };

  return async (req, res) => {
    const json = (status, payload, headers = {}) => {
      res.status(status).set(headers).json(payload);
    };
    const tooLarge = bytes =>
      json(413, {
        error: 'El original DICOM supera los 30 MB que admite esta conexión.',
        code: 'too-large',
        ...(bytes ? { bytes } : {}),
      });
    const cors = applySantiagoCors(req, res, {
      methods: 'POST, OPTIONS',
      headers: 'Authorization, Content-Type',
      exposeHeaders: 'Retry-After, Server-Timing',
    });
    if (cors.handled) return;
    if (req.method !== 'POST') return json(405, { error: 'Method not allowed' });

    const authStart = performance.now();
    const [scheme, token] = String(req.get('authorization') || '')
      .trim()
      .split(/\s+/, 2);
    const unauthenticated = () =>
      json(401, { error: 'Se requiere una sesión con acceso a radiología.' });
    if (scheme !== 'Bearer' || !token) return unauthenticated();

    const rawLength = Buffer.isBuffer(req.rawBody) ? req.rawBody.length : 0;
    const body = req.body;
    const isExplicitSliceAction =
      body && typeof body === 'object' && !Array.isArray(body) && body.action === 'instance';

    // Opening a study always checks Auth revocation (`verifyIdToken`) and the user's radiology
    // role, warming a short-lived 45s cache bound to the exact verified token fingerprint
    // (SHA-256 digest) so a new session can never renew access for an older revoked token.
    const currentMs = now();
    const tokenFingerprint = crypto.createHash('sha256').update(token).digest('hex');
    let decoded = null;
    let roleVerifiedViaCache = false;
    if (isExplicitSliceAction && verifyIdTokenFast !== verifyIdToken) {
      let fastDecoded;
      try {
        fastDecoded = await verifyIdTokenFast(token);
      } catch {
        return unauthenticated();
      }
      const fastSubject = typeof fastDecoded?.sub === 'string' ? fastDecoded.sub : '';
      const fastEmail = normalizeEmail(fastDecoded?.email);
      if (!fastSubject || !fastEmail) return unauthenticated();
      if (hasFreshAuthorizedRole(`${fastSubject}:${fastEmail}:${tokenFingerprint}`, currentMs)) {
        decoded = fastDecoded;
        roleVerifiedViaCache = true;
      }
    }

    if (!decoded) {
      try {
        decoded = await verifyIdToken(token);
      } catch {
        return unauthenticated();
      }
    }
    const subject = typeof decoded?.sub === 'string' ? decoded.sub : '';
    const email = normalizeEmail(decoded?.email);
    if (!subject || !email) return unauthenticated();

    const roleCacheKey = `${subject}:${email}:${tokenFingerprint}`;
    if (
      !roleVerifiedViaCache &&
      (!isExplicitSliceAction || !hasFreshAuthorizedRole(roleCacheKey, currentMs))
    ) {
      let role;
      try {
        role = await resolveRoleForEmail(email, {
          auth: { uid: decoded.uid || subject, token: decoded },
        });
      } catch {
        return json(503, { error: 'No se pudo verificar el acceso a radiología. Reintenta.' });
      }
      if (!canAccessMmradRole(role)) {
        authorizedRoleCache.delete(roleCacheKey);
        return json(403, { error: 'Se requiere una sesión con acceso a radiología.' });
      }
      rememberAuthorizedRole(roleCacheKey, currentMs);
    }
    const authMs = performance.now() - authStart;

    if (rawLength > MAX_REQUEST_BYTES || !body || typeof body !== 'object' || Array.isArray(body)) {
      return json(400, { error: 'Solicitud DICOM no válida.' });
    }

    if (body.action === 'metadata') {
      if (isMetadataRateLimited(subject)) {
        return json(
          429,
          { error: 'Demasiadas solicitudes. Reintenta en un minuto.' },
          { 'Retry-After': '60' }
        );
      }
      const link = normalizeMmradUrl(typeof body.link === 'string' ? body.link : null);
      const patient = typeof body.patientId === 'string' ? body.patientId.trim() : '';
      const document = normalizeDicomPatientId(patient);
      const registered =
        typeof body.registeredPatientId === 'string' ? body.registeredPatientId.trim() : '';
      if (
        !link ||
        !/^[0-9.kK\s-]{2,16}$/.test(patient) ||
        !/^\d{1,8}[\dK]$/.test(document) ||
        !isValidRut(document) ||
        (registered && !isSameRutWithOtherVerifier(document, registered))
      ) {
        return json(400, { error: 'Estudio o paciente no válido.' });
      }
      const withIdentity = study =>
        registered ? { ...study, registeredPatientId: normalizeDicomPatientId(registered) } : study;
      try {
        if (isUniversitasLink(link)) {
          const { access, manifest } = await loadUniversitas(link, AbortSignal.timeout(25_000));
          return json(
            200,
            withIdentity(normalizeUniversitasStudy(manifest, access, patient, subject))
          );
        }
        const { uid, metadata } = await loadVendorMetadata(link, AbortSignal.timeout(25_000));
        return json(200, withIdentity(normalizeVendorStudy(metadata, uid, patient, subject)));
      } catch {
        return json(502, {
          error:
            'No se pudo abrir el estudio o verificar su paciente en MMRAD. Vuelve a intentarlo o utiliza el visor externo.',
        });
      }
    }

    const isLegacyInstance = body.action === undefined;
    if ((!isExplicitSliceAction && !isLegacyInstance) || typeof body.ticket !== 'string') {
      return json(400, { error: 'Solicitud DICOM no válida.' });
    }

    if (isRateLimited(subject)) {
      return json(
        429,
        { error: 'Demasiadas solicitudes. Reintenta en un minuto.' },
        { 'Retry-After': '60' }
      );
    }

    let ticket;
    let upstreamUrl;
    let upstreamHeaders;
    try {
      ticket = verifyInstanceTicket(body.ticket, subject, Date.now(), {
        requireUniversitas: isLegacyInstance,
      });
      if (ticket.viewer === 'universitas' && ticket.session) {
        const universitas = universitasInstanceRequest(ticket);
        upstreamUrl = universitas.url;
        upstreamHeaders = {
          Referer: `${UNIVERSITAS_ORIGIN}/`,
          Accept: 'application/dicom',
          Cookie: universitas.cookie,
        };
      } else {
        upstreamUrl = instanceWadoUrl(ticket);
        upstreamHeaders = {
          Referer: `${MMRAD_VIEWER}/viewer/${ticket.study}`,
          Accept: 'application/dicom',
        };
      }
    } catch (error) {
      return json(403, {
        error: 'El acceso al estudio no es válido o venció. Vuelve a abrir el visor.',
        ...(error instanceof InstanceTicketExpiredError ? { code: 'ticket-expired' } : {}),
      });
    }

    const departed = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) departed.abort();
    });
    let receivedHeaders = false;
    const upstreamStart = performance.now();
    try {
      const response = await fetchImpl(upstreamUrl, {
        redirect: 'error',
        signal: AbortSignal.any([departed.signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]),
        headers: upstreamHeaders,
      });
      receivedHeaders = true;
      const upstreamHeadersMs = performance.now() - upstreamStart;
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        const transient = TRANSIENT_UPSTREAM.has(response.status);
        const retry = retryAfterSeconds(response.headers.get('retry-after'));
        return json(
          transient ? (response.status === 429 ? 429 : 503) : 422,
          { error: 'MMRAD no pudo entregar este original DICOM.' },
          retry ? { 'Retry-After': String(retry) } : {}
        );
      }
      const declared = Number(response.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > MAX_ORIGINAL_BYTES) {
        await response.body?.cancel().catch(() => undefined);
        return tooLarge(declared);
      }
      const bodyStart = performance.now();
      const bytes = await readBoundedBody(response, MAX_ORIGINAL_BYTES);
      const upstreamBodyMs = performance.now() - bodyStart;
      if (bytes.length < 132 || bytes.toString('latin1', 128, 132) !== 'DICM') {
        return json(422, { error: 'MMRAD no entregó un original DICOM válido.' });
      }
      res.status(200).set({
        'Content-Type': 'application/dicom',
        'Content-Length': String(bytes.length),
        'Server-Timing': [
          `auth;dur=${authMs.toFixed(1)}`,
          `upstream;dur=${(performance.now() - upstreamStart).toFixed(1)}`,
          `upstream_headers;dur=${upstreamHeadersMs.toFixed(1)}`,
          `upstream_body;dur=${upstreamBodyMs.toFixed(1)}`,
        ].join(', '),
      });
      return res.end(bytes);
    } catch (error) {
      if (error instanceof BoundedResponseTooLargeError) return tooLarge();
      if (departed.signal.aborted) return undefined;
      const errorName =
        typeof error === 'object' &&
        error !== null &&
        'name' in error &&
        typeof error.name === 'string'
          ? error.name
          : '';
      const transient =
        !receivedHeaders ||
        error instanceof TypeError ||
        ['AbortError', 'TimeoutError'].includes(errorName);
      return json(transient ? 502 : 422, {
        error: 'No se pudo descargar el original DICOM desde MMRAD.',
      });
    }
  };
};

const createMmradDicomSantiagoFunction = dependencies =>
  createSantiagoHttpFunction(createMmradDicomSantiagoHandler(dependencies), {
    options: {
      secrets: ['MMRAD_USERNAME', 'MMRAD_PASSWORD'],
      memory: '1GiB',
      concurrency: 4,
      maxInstances: 10,
      timeoutSeconds: 180,
    },
    fallbackError: 'No se pudo descargar el original DICOM.',
  });

module.exports = {
  ALLOWED_ORIGINS,
  MAX_ORIGINAL_BYTES,
  MMRAD_ALLOWED_ROLES,
  createMmradDicomSantiagoFunction,
  createMmradDicomSantiagoHandler,
};
