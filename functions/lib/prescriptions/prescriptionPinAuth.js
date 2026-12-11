const crypto = require('crypto');
const net = require('net');
const { promisify } = require('util');
const { HttpsError } = require('firebase-functions/v2/https');
const { resolveCallerRole } = require('../auth/authEmailUtils');
const { isClinicalStaffRole } = require('../auth/rolePredicates');
const { redactError } = require('../logging/redaction');
const {
  getAccessConfigRef,
  getFunctionsTelemetryRef,
  getPinLockoutRef,
} = require('./prescriptionUploadReadSupport');

// All QR access PINs must be at least 6 characters; legacy 4-digit or pre-v2
// PIN configurations must be rotated by an administrator.
const MIN_PIN_LENGTH = 6;
const MIN_NEW_PIN_LENGTH = 6;
const MAX_PIN_LENGTH = 12;
const PIN_POLICY_VERSION = 2;

// Two-layer brute-force protection:
// 1. Per-source lockout (5 failures / 15 min) prevents one anonymous client from locking out the ward.
// 2. Global circuit-breaker (25 failures across all sources / 15 min) caps distributed IP rotation
//    and emits a structured security alert without PII or PIN data.
const MAX_PIN_FAILED_ATTEMPTS = 5;
const PIN_LOCKOUT_MINUTES = 15;
const PIN_LOCKOUT_MS = PIN_LOCKOUT_MINUTES * 60 * 1000;
const PIN_LOCKOUT_TTL_MS = 24 * 60 * 60 * 1000;

const MAX_GLOBAL_PIN_FAILED_ATTEMPTS = 25;
const GLOBAL_PIN_WINDOW_MINUTES = 15;
const GLOBAL_PIN_WINDOW_MS = GLOBAL_PIN_WINDOW_MINUTES * 60 * 1000;
const GLOBAL_PIN_LOCKOUT_MINUTES = 15;
const GLOBAL_PIN_LOCKOUT_MS = GLOBAL_PIN_LOCKOUT_MINUTES * 60 * 1000;

/**
 * @typedef {import('./prescriptionUploadReadSupport').PrescriptionFirestore} PrescriptionFirestore
 */

/**
 * @typedef {{
 *   N?: number;
 *   r?: number;
 *   p?: number;
 *   keyLength?: number;
 * }} ScryptParamsInput
 */

/**
 * @typedef {{
 *   N: number;
 *   r: number;
 *   p: number;
 *   keyLength: number;
 * }} NormalizedScryptParams
 */

/**
 * @typedef {{ kind: 'locked'; minutesLeft: number }
 *   | { kind: 'lockedNow' }
 *   | { kind: 'globalLocked'; minutesLeft: number }
 *   | { kind: 'globalLockedNow'; sourceKeyPrefix: string; attempts: number }
 *   | { kind: 'invalid' }
 *   | { kind: 'valid'; pinSalt: string }} PinValidationTxOutcome
 */

/**
 * @typedef {{
 *   source: 'authenticated';
 *   uid: string;
 *   email: string | undefined;
 *   pinSalt?: undefined;
 * } | {
 *   source: 'qr_pin';
 *   uid?: undefined;
 *   email?: undefined;
 *   pinSalt: string | null;
 * }} UploaderIdentity
 */

/**
 * Validates and normalizes an IPv4/IPv6 address (unwrapping IPv4-mapped IPv6).
 *
 * @param {unknown} candidate
 * @returns {string}
 */
const normalizeIpAddress = candidate => {
  const raw = String(candidate || '').trim();
  if (!raw) return '';
  const unwrapped = raw.toLowerCase().startsWith('::ffff:') ? raw.slice(7) : raw;
  return net.isIP(unwrapped) ? unwrapped.toLowerCase() : '';
};

/**
 * Extracts the client IP from the rightmost valid hop appended by the trusted proxy
 * (Cloud Run / Google Front End), preventing callers from spoofing leftmost
 * `X-Forwarded-For` entries to evade per-source lockout.
 *
 * @param {HttpRequestLike | null | undefined} rawRequest
 * @returns {string}
 */
const extractTrustedClientIp = rawRequest => {
  if (!rawRequest) return '';
  const forwardedRaw =
    typeof rawRequest.get === 'function'
      ? rawRequest.get('x-forwarded-for')
      : rawRequest.headers?.['x-forwarded-for'];
  const forwardedList = Array.isArray(forwardedRaw)
    ? forwardedRaw.join(',')
    : typeof forwardedRaw === 'string'
      ? forwardedRaw
      : '';
  const validHops = forwardedList.split(',').map(normalizeIpAddress).filter(Boolean);
  if (validHops.length > 0) {
    return validHops[validHops.length - 1] || '';
  }
  return (
    normalizeIpAddress(rawRequest.socket?.remoteAddress) || normalizeIpAddress(rawRequest.ip) || ''
  );
};

/**
 * @param {CallableContextLike | null | undefined} context
 * @returns {string}
 */
const resolvePinCallerSourceKey = context => {
  const rawIp = extractTrustedClientIp(context?.rawRequest);
  const uid = String(context?.auth?.uid || '').trim();
  const source = rawIp ? `ip:${rawIp}` : uid ? `uid:${uid}` : 'ip:unknown';
  return crypto.createHash('sha256').update(source).digest('hex');
};

/**
 * Emits a structured security alert (Cloud Logging + best-effort Firestore telemetry)
 * when the global QR PIN brute-force circuit-breaker trips. Never includes PII, PIN, or raw IP.
 *
 * @param {FirestoreLike} db
 * @param {{ sourceKeyPrefix: string; attempts: number; nowMs: number }} details
 * @returns {Promise<void>}
 */
const recordGlobalCircuitBreakerAlert = async (db, { sourceKeyPrefix, attempts, nowMs }) => {
  const createdAt = new Date(nowMs).toISOString();
  const expireAt = new Date(nowMs + 30 * 24 * 60 * 60 * 1000);
  const alertPayload = {
    severity: 'ALERT',
    service: 'prescriptions',
    event: 'PRESCRIPTION_PIN_GLOBAL_CIRCUIT_BREAKER_TRIPPED',
    attempts,
    threshold: MAX_GLOBAL_PIN_FAILED_ATTEMPTS,
    windowMinutes: GLOBAL_PIN_WINDOW_MINUTES,
    lockoutMinutes: GLOBAL_PIN_LOCKOUT_MINUTES,
    triggerSourceHashPrefix: sourceKeyPrefix,
    createdAt,
  };
  console.error(JSON.stringify(alertPayload));
  try {
    const telemetryId = `pin_cb_${nowMs}_${crypto.randomBytes(4).toString('hex')}`;
    await getFunctionsTelemetryRef(db)
      .doc(telemetryId)
      .set({ ...alertPayload, expireAt });
  } catch (error) {
    console.error(
      '[prescriptions/pin] failed to write circuit-breaker telemetry:',
      redactError(error)
    );
  }
};
const PIN_HASH_ALGORITHM = 'scrypt';
const PIN_SCRYPT_PARAMS = Object.freeze({
  N: 16_384,
  r: 8,
  p: 1,
  keyLength: 32,
});
/** @type {(password: string, salt: string, keylen: number, options: crypto.ScryptOptions) => Promise<Buffer>} */
const scryptAsync =
  /** @type {(password: string, salt: string, keylen: number, options: crypto.ScryptOptions) => Promise<Buffer>} */ (
    /** @type {unknown} */ (promisify(crypto.scrypt))
  );

/**
 * @param {ScryptParamsInput | null | undefined} params
 * @returns {NormalizedScryptParams}
 */
const normalizeScryptParams = params => ({
  N: Number(params?.N || PIN_SCRYPT_PARAMS.N),
  r: Number(params?.r || PIN_SCRYPT_PARAMS.r),
  p: Number(params?.p || PIN_SCRYPT_PARAMS.p),
  keyLength: Number(params?.keyLength || PIN_SCRYPT_PARAMS.keyLength),
});

/**
 * @param {string} pin
 * @param {string} salt
 * @param {ScryptParamsInput} [params]
 * @returns {Promise<string>}
 */
const hashPin = async (pin, salt, params = PIN_SCRYPT_PARAMS) => {
  const normalized = normalizeScryptParams(params);
  const derivedKey = await scryptAsync(String(pin), String(salt), normalized.keyLength, {
    N: normalized.N,
    r: normalized.r,
    p: normalized.p,
  });
  return derivedKey.toString('hex');
};

/**
 * @param {string} pin
 * @param {string} salt
 * @returns {string}
 */
const hashPinLegacySha256 = (pin, salt) =>
  crypto.createHash('sha256').update(`${pin}:${salt}`).digest('hex');

/**
 * @param {unknown} candidateHex
 * @param {unknown} storedHex
 * @returns {boolean}
 */
const hashesMatchTimingSafe = (candidateHex, storedHex) => {
  if (typeof candidateHex !== 'string' || typeof storedHex !== 'string') return false;
  const candidateBuffer = Buffer.from(candidateHex, 'utf8');
  const storedBuffer = Buffer.from(storedHex, 'utf8');
  if (candidateBuffer.length !== storedBuffer.length) return false;
  return crypto.timingSafeEqual(candidateBuffer, storedBuffer);
};

/** @returns {string} */
const generatePinSalt = () => crypto.randomBytes(16).toString('hex');

/**
 * @param {CallableContextLike | null | undefined} context
 * @returns {void}
 */
const requireAuthentication = context => {
  if (!context?.auth) {
    throw new HttpsError('unauthenticated', 'User must be authenticated.');
  }
};

// A valid PIN authorizes on its own, so a role that could not be read must not stop it.
/**
 * @param {CallableContextLike | undefined} context
 * @param {JsonRecord} payload
 * @param {ResolveRoleForEmailFn} resolveRoleForEmail
 * @returns {Promise<string | null | undefined>}
 */
const resolveCallerRoleBeforePin = async (context, payload, resolveRoleForEmail) => {
  try {
    return await resolveCallerRole(context, resolveRoleForEmail);
  } catch (error) {
    if (!payload.pin) throw error;
    return 'unauthorized';
  }
};

/**
 * @param {unknown} pin
 * @param {number} [minLength]
 * @returns {string}
 */
const requirePinString = (pin, minLength = MIN_PIN_LENGTH) => {
  if (typeof pin !== 'string' || !pin.trim()) {
    throw new HttpsError('invalid-argument', 'PIN ausente o inválido.');
  }
  const trimmed = pin.trim();
  if (trimmed.length < minLength || trimmed.length > MAX_PIN_LENGTH) {
    throw new HttpsError(
      'invalid-argument',
      `PIN debe tener entre ${minLength} y ${MAX_PIN_LENGTH} caracteres.`
    );
  }
  return trimmed;
};

/**
 * @param {unknown} pin
 * @returns {string}
 */
const requireNewPinString = pin => requirePinString(pin, MIN_NEW_PIN_LENGTH);

/**
 * @param {PrescriptionFirestore} firestore
 * @param {unknown} providedPin
 * @param {CallableContextLike | null | undefined} [context]
 * @returns {Promise<{ pinSalt: string }>}
 */
const validatePinAgainstConfig = async (firestore, providedPin, context = undefined) => {
  const trimmed = requirePinString(providedPin);
  const db = /** @type {FirestoreLike} */ (/** @type {unknown} */ (firestore));
  const configRef = getAccessConfigRef(db);
  const sourceKey = resolvePinCallerSourceKey(context);
  const lockoutRef = getPinLockoutRef(db, sourceKey);
  /** @type {Map<string, string>} */
  const scryptCache = new Map();
  // Global circuit-breaker check, per-source lock check, hash comparison and counter
  // updates share one transaction so concurrent attempts always see fresh state.
  /** @type {PinValidationTxOutcome} */
  const outcome = await db.runTransaction(
    /** @returns {Promise<PinValidationTxOutcome>} */
    async tx => {
      const [configSnap, lockoutSnap] = await Promise.all([tx.get(configRef), tx.get(lockoutRef)]);
      if (!configSnap.exists) {
        throw new HttpsError(
          'failed-precondition',
          'Acceso de recetas no configurado. Pide al administrador que defina un PIN.'
        );
      }
      const data = configSnap.data() || {};
      const pinHash = typeof data.pinHash === 'string' ? data.pinHash : '';
      const pinSalt = typeof data.pinSalt === 'string' ? data.pinSalt : '';
      if (!pinHash || !pinSalt) {
        throw new HttpsError('failed-precondition', 'Acceso de recetas no configurado.');
      }

      if (
        data.pinHashAlgorithm !== PIN_HASH_ALGORITHM ||
        Number(data.pinPolicyVersion || 0) < PIN_POLICY_VERSION
      ) {
        throw new HttpsError(
          'failed-precondition',
          'El PIN configurado requiere rotación por un administrador a un código de al menos 6 dígitos.'
        );
      }

      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const expireAt = new Date(now + PIN_LOCKOUT_TTL_MS);

      const globalLockedUntil =
        typeof data.globalLockedUntil === 'string' ? data.globalLockedUntil : '';
      if (globalLockedUntil && Date.parse(globalLockedUntil) > now) {
        const minutesLeft = Math.max(1, Math.ceil((Date.parse(globalLockedUntil) - now) / 60_000));
        return { kind: 'globalLocked', minutesLeft };
      }

      const lockoutData = lockoutSnap.exists ? lockoutSnap.data() || {} : {};
      const lockedUntil =
        typeof lockoutData.lockedUntil === 'string' ? lockoutData.lockedUntil : '';
      if (lockedUntil && Date.parse(lockedUntil) > now) {
        const minutesLeft = Math.max(1, Math.ceil((Date.parse(lockedUntil) - now) / 60_000));
        return { kind: 'locked', minutesLeft };
      }

      const rawParams =
        data.pinHashParams && typeof data.pinHashParams === 'object'
          ? /** @type {ScryptParamsInput} */ (data.pinHashParams)
          : undefined;
      const params = normalizeScryptParams(rawParams);
      const cacheKey = `${pinSalt}:${params.N}:${params.r}:${params.p}:${params.keyLength}`;
      let candidate = scryptCache.get(cacheKey);
      if (!candidate) {
        candidate = await hashPin(trimmed, pinSalt, params);
        scryptCache.set(cacheKey, candidate);
      }

      // Failed attempts are committed and reported after the transaction;
      // throwing here would roll the counter updates back.
      if (!hashesMatchTimingSafe(candidate, pinHash)) {
        const failedAttempts = Number(lockoutData.failedAttempts || 0) + 1;
        /** @type {{ failedAttempts: number; lockedUntil?: string; updatedAt: string; expireAt: Date }} */
        const sourceUpdate = { failedAttempts, updatedAt: nowIso, expireAt };
        if (failedAttempts >= MAX_PIN_FAILED_ATTEMPTS) {
          sourceUpdate.lockedUntil = new Date(now + PIN_LOCKOUT_MS).toISOString();
          sourceUpdate.failedAttempts = 0; // Reset counter when entering lockout.
        }
        tx.set(lockoutRef, sourceUpdate, { merge: true });

        const windowStartedMs =
          typeof data.globalFailureWindowStartedAt === 'string'
            ? Date.parse(data.globalFailureWindowStartedAt)
            : Number.NaN;
        const windowActive =
          Number.isFinite(windowStartedMs) && now - windowStartedMs < GLOBAL_PIN_WINDOW_MS;
        const globalAttempts = (windowActive ? Number(data.globalFailedAttempts || 0) : 0) + 1;
        const nextWindowStartedAt = windowActive ? data.globalFailureWindowStartedAt : nowIso;

        if (globalAttempts >= MAX_GLOBAL_PIN_FAILED_ATTEMPTS) {
          tx.set(
            configRef,
            {
              globalFailedAttempts: 0,
              globalFailureWindowStartedAt: null,
              globalLockedUntil: new Date(now + GLOBAL_PIN_LOCKOUT_MS).toISOString(),
              globalLockoutTrippedAt: nowIso,
            },
            { merge: true }
          );
          return {
            kind: 'globalLockedNow',
            sourceKeyPrefix: sourceKey.slice(0, 12),
            attempts: globalAttempts,
          };
        }

        tx.set(
          configRef,
          {
            globalFailedAttempts: globalAttempts,
            globalFailureWindowStartedAt: nextWindowStartedAt,
            globalLockedUntil: null,
          },
          { merge: true }
        );
        return sourceUpdate.lockedUntil ? { kind: 'lockedNow' } : { kind: 'invalid' };
      }

      // Successful PIN: clear any in-flight failure counter / lockout marker for this source
      // while preserving TTL so stale lockout documents expire automatically.
      if (lockoutData.failedAttempts || lockoutData.lockedUntil) {
        tx.set(
          lockoutRef,
          { failedAttempts: 0, lockedUntil: null, updatedAt: nowIso, expireAt },
          { merge: true }
        );
      }
      return { kind: 'valid', pinSalt };
    }
  );

  if (outcome.kind === 'globalLockedNow') {
    await recordGlobalCircuitBreakerAlert(db, {
      sourceKeyPrefix: outcome.sourceKeyPrefix,
      attempts: outcome.attempts,
      nowMs: Date.now(),
    });
    throw new HttpsError(
      'permission-denied',
      `Acceso QR pausado temporalmente por seguridad (${GLOBAL_PIN_LOCKOUT_MINUTES} minutos) tras múltiples intentos fallidos. Usa sesión clínica o contacta a administración.`
    );
  }
  if (outcome.kind === 'globalLocked') {
    throw new HttpsError(
      'permission-denied',
      `Acceso QR pausado temporalmente por seguridad. Reintenta en ${outcome.minutesLeft} minuto(s) o usa sesión clínica.`
    );
  }
  if (outcome.kind === 'locked') {
    throw new HttpsError(
      'permission-denied',
      `Demasiados intentos fallidos. Reintenta en ${outcome.minutesLeft} minuto(s).`
    );
  }
  if (outcome.kind === 'lockedNow') {
    throw new HttpsError(
      'permission-denied',
      `Demasiados intentos fallidos. Acceso bloqueado por ${PIN_LOCKOUT_MINUTES} minutos.`
    );
  }
  if (outcome.kind === 'invalid') {
    throw new HttpsError('permission-denied', 'PIN inválido.');
  }
  return { pinSalt: outcome.pinSalt };
};

/**
 * @param {{
 *   firestore: PrescriptionFirestore;
 *   context: CallableContextLike | undefined;
 *   payload: JsonRecord;
 *   resolveRoleForEmail: ResolveRoleForEmailFn;
 * }} params
 * @returns {Promise<{ isAuthenticatedStaff: boolean; pinSalt: string | null }>}
 */
const resolveUploadPickerAccess = async ({ firestore, context, payload, resolveRoleForEmail }) => {
  if (context?.auth) {
    const role = await resolveCallerRoleBeforePin(context, payload, resolveRoleForEmail);
    if (isClinicalStaffRole(role)) return { isAuthenticatedStaff: true, pinSalt: null };
    if (payload.pin) {
      const validated = await validatePinAgainstConfig(firestore, payload.pin, context);
      return { isAuthenticatedStaff: false, pinSalt: validated?.pinSalt || null };
    }
    throw new HttpsError(
      'permission-denied',
      'No tienes permiso para ver el selector de pacientes. Usa el QR + PIN.'
    );
  }
  const validated = await validatePinAgainstConfig(firestore, payload.pin, context);
  return { isAuthenticatedStaff: false, pinSalt: validated?.pinSalt || null };
};

/**
 * Resolves the uploader identity for a `submitPrescriptionPhotoSantiago` call.
 * Authenticated clinicians with an upload-allowed role take precedence;
 * otherwise the call must include a valid PIN (QR flow). Mixed flows
 * (authenticated user without role + PIN) fall back to the PIN path.
 *
 * @param {{
 *   firestore: PrescriptionFirestore;
 *   context: CallableContextLike | undefined;
 *   payload: JsonRecord;
 *   resolveRoleForEmail: ResolveRoleForEmailFn;
 * }} params
 * @returns {Promise<UploaderIdentity>}
 */
const resolveUploaderIdentity = async ({ firestore, context, payload, resolveRoleForEmail }) => {
  if (context?.auth) {
    const role = await resolveCallerRoleBeforePin(context, payload, resolveRoleForEmail);
    if (isClinicalStaffRole(role)) {
      return {
        source: 'authenticated',
        uid: context.auth.uid,
        email: String(context.auth.token?.email || '') || undefined,
      };
    }
    if (payload.pin) {
      const validated = await validatePinAgainstConfig(firestore, payload.pin, context);
      return { source: 'qr_pin', pinSalt: validated?.pinSalt || null };
    }
    throw new HttpsError(
      'permission-denied',
      'No tienes permiso para subir recetas. Usa el QR + PIN.'
    );
  }

  const validated = await validatePinAgainstConfig(firestore, payload.pin, context);
  return { source: 'qr_pin', pinSalt: validated?.pinSalt || null };
};

module.exports = {
  MIN_PIN_LENGTH,
  MIN_NEW_PIN_LENGTH,
  MAX_PIN_LENGTH,
  PIN_POLICY_VERSION,
  MAX_PIN_FAILED_ATTEMPTS,
  PIN_LOCKOUT_MINUTES,
  PIN_LOCKOUT_TTL_MS,
  MAX_GLOBAL_PIN_FAILED_ATTEMPTS,
  GLOBAL_PIN_WINDOW_MINUTES,
  GLOBAL_PIN_LOCKOUT_MINUTES,
  PIN_HASH_ALGORITHM,
  PIN_SCRYPT_PARAMS,
  extractTrustedClientIp,
  hashPin,
  hashPinLegacySha256,
  hashesMatchTimingSafe,
  generatePinSalt,
  requireAuthentication,
  resolveCallerRole,
  resolvePinCallerSourceKey,
  requirePinString,
  requireNewPinString,
  validatePinAgainstConfig,
  resolveUploadPickerAccess,
  resolveUploaderIdentity,
};
