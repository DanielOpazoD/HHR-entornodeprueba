const crypto = require('crypto');
const { promisify } = require('util');
const { HttpsError } = require('firebase-functions/v2/https');
const { resolveCallerRole } = require('../auth/authEmailUtils');
const { isClinicalStaffRole } = require('../auth/rolePredicates');
const { getAccessConfigRef, getPinLockoutRef } = require('./prescriptionUploadReadSupport');

// Existing configured PINs down to 4 digits remain valid until rotated;
// newly configured PINs must be at least 6 digits.
const MIN_PIN_LENGTH = 4;
const MIN_NEW_PIN_LENGTH = 6;
const MAX_PIN_LENGTH = 12;

// Brute-force protection. Tracked per hashed caller IP so one anonymous client
// cannot lock out the entire hospital.
const MAX_PIN_FAILED_ATTEMPTS = 5;
const PIN_LOCKOUT_MINUTES = 15;
const PIN_LOCKOUT_MS = PIN_LOCKOUT_MINUTES * 60 * 1000;

const resolvePinCallerSourceKey = context => {
  const rawIp = String(
    context?.rawRequest?.ip || context?.rawRequest?.socket?.remoteAddress || ''
  ).trim();
  const uid = String(context?.auth?.uid || '').trim();
  const source = rawIp ? `ip:${rawIp}` : uid ? `uid:${uid}` : 'ip:unknown';
  return crypto.createHash('sha256').update(source).digest('hex');
};
const PIN_HASH_ALGORITHM = 'scrypt';
const PIN_SCRYPT_PARAMS = Object.freeze({
  N: 16_384,
  r: 8,
  p: 1,
  keyLength: 32,
});
/** @type {(password: string, salt: string, keylen: number, options: crypto.ScryptOptions) => Promise<Buffer>} */
const scryptAsync = /** @type {any} */ (promisify(crypto.scrypt));

const normalizeScryptParams = params => ({
  N: Number(params?.N || PIN_SCRYPT_PARAMS.N),
  r: Number(params?.r || PIN_SCRYPT_PARAMS.r),
  p: Number(params?.p || PIN_SCRYPT_PARAMS.p),
  keyLength: Number(params?.keyLength || PIN_SCRYPT_PARAMS.keyLength),
});

/**
 * @param {string} pin
 * @param {string} salt
 * @param {{ N?: number; r?: number; p?: number; keyLength?: number }} [params]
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

const hashPinLegacySha256 = (pin, salt) =>
  crypto.createHash('sha256').update(`${pin}:${salt}`).digest('hex');

const hashesMatchTimingSafe = (candidateHex, storedHex) => {
  if (typeof candidateHex !== 'string' || typeof storedHex !== 'string') return false;
  const candidateBuffer = Buffer.from(candidateHex, 'utf8');
  const storedBuffer = Buffer.from(storedHex, 'utf8');
  if (candidateBuffer.length !== storedBuffer.length) return false;
  return crypto.timingSafeEqual(candidateBuffer, storedBuffer);
};

const generatePinSalt = () => crypto.randomBytes(16).toString('hex');

const requireAuthentication = context => {
  if (!context?.auth) {
    throw new HttpsError('unauthenticated', 'User must be authenticated.');
  }
};

// A valid PIN authorizes on its own, so a role that could not be read must not stop it.
const resolveCallerRoleBeforePin = async (context, payload, resolveRoleForEmail) => {
  try {
    return await resolveCallerRole(context, resolveRoleForEmail);
  } catch (error) {
    if (!payload.pin) throw error;
    return 'unauthorized';
  }
};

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

const requireNewPinString = pin => requirePinString(pin, MIN_NEW_PIN_LENGTH);

const validatePinAgainstConfig = async (firestore, providedPin, context = undefined) => {
  const trimmed = requirePinString(providedPin);
  const configRef = getAccessConfigRef(firestore);
  const lockoutRef = getPinLockoutRef(firestore, resolvePinCallerSourceKey(context));
  /** @type {Map<string, string>} */
  const scryptCache = new Map();
  // The per-source lock check, hash comparison and counter update share one
  // transaction so every failed attempt counts against fresh state without
  // blocking unrelated hospital callers.
  const outcome = await firestore.runTransaction(async tx => {
    const [configSnap, lockoutSnap] = await Promise.all([tx.get(configRef), tx.get(lockoutRef)]);
    if (!configSnap.exists) {
      throw new HttpsError(
        'failed-precondition',
        'Acceso de recetas no configurado. Pide al administrador que defina un PIN.'
      );
    }
    const data = configSnap.data() || {};
    if (!data.pinHash || !data.pinSalt) {
      throw new HttpsError('failed-precondition', 'Acceso de recetas no configurado.');
    }

    const lockoutData = lockoutSnap.exists ? lockoutSnap.data() || {} : {};
    const now = Date.now();
    if (lockoutData.lockedUntil && Date.parse(lockoutData.lockedUntil) > now) {
      const minutesLeft = Math.max(
        1,
        Math.ceil((Date.parse(lockoutData.lockedUntil) - now) / 60_000)
      );
      return { kind: 'locked', minutesLeft };
    }

    let candidate;
    if (data.pinHashAlgorithm === PIN_HASH_ALGORITHM) {
      const params = normalizeScryptParams(data.pinHashParams);
      const cacheKey = `${data.pinSalt}:${params.N}:${params.r}:${params.p}:${params.keyLength}`;
      candidate = scryptCache.get(cacheKey);
      if (!candidate) {
        candidate = await hashPin(trimmed, data.pinSalt, params);
        scryptCache.set(cacheKey, candidate);
      }
    } else {
      candidate = hashPinLegacySha256(trimmed, data.pinSalt);
    }
    // Failed attempts are committed and reported after the transaction;
    // throwing here would roll the counter update back.
    if (!hashesMatchTimingSafe(candidate, data.pinHash)) {
      const failedAttempts = Number(lockoutData.failedAttempts || 0) + 1;
      /** @type {{ failedAttempts: number; lockedUntil?: string; updatedAt: string }} */
      const update = { failedAttempts, updatedAt: new Date(now).toISOString() };
      if (failedAttempts >= MAX_PIN_FAILED_ATTEMPTS) {
        update.lockedUntil = new Date(now + PIN_LOCKOUT_MS).toISOString();
        update.failedAttempts = 0; // Reset counter when entering lockout.
      }
      tx.set(lockoutRef, update, { merge: true });
      return { kind: update.lockedUntil ? 'lockedNow' : 'invalid' };
    }

    // Successful PIN: clear any in-flight failure counter / lockout marker for this source.
    if (lockoutData.failedAttempts || lockoutData.lockedUntil) {
      tx.set(
        lockoutRef,
        { failedAttempts: 0, lockedUntil: null, updatedAt: new Date(now).toISOString() },
        { merge: true }
      );
    }
    return { kind: 'valid', pinSalt: String(data.pinSalt) };
  });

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
  PIN_HASH_ALGORITHM,
  PIN_SCRYPT_PARAMS,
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
