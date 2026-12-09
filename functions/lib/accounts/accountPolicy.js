const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { HttpsError } = require('firebase-functions/v2/https');

/**
 * @typedef {import('firebase-admin/firestore').Firestore} AccountFirestore
 * @typedef {import('firebase-admin/firestore').Transaction} AccountTransaction
 * @typedef {import('firebase-admin/firestore').DocumentReference} AccountDocumentRef
 * @typedef {import('firebase-admin/firestore').DocumentSnapshot} AccountDocumentSnapshot
 * @typedef {import('firebase-admin/auth').Auth} AccountAuth
 * @typedef {import('firebase-admin/auth').UserRecord} AccountAuthUserRecord
 * @typedef {CallableContextLike | import('firebase-functions/v2/https').CallableRequest<unknown>} AccountCallableContext
 * @typedef {'provisioning' | 'pending' | 'setting_password' | 'active' | 'suspended' | 'retired'} AccountStatus
 */

/**
 * @typedef {{
 *   name: string;
 *   role: string;
 *   hospitalId?: string;
 *   status: AccountStatus;
 *   version: number;
 *   createdAt?: number;
 *   updatedAt?: number;
 *   operationId?: string;
 *   credentialOperation?: string | null;
 *   credentialStartedAt?: number | null;
 *   initialPasswordEnabled?: boolean;
 *   initialPasswordHash?: string | null;
 *   initialPasswordExpiresAt?: number | null;
 *   suspendedFrom?: AccountStatus;
 *   deletedAt?: number | null;
 * }} AccountAccessDoc
 */

/**
 * @typedef {{
 *   rut?: string;
 *   recoveryEmail?: string;
 *   verifiedBy?: string;
 *   verifiedAt?: number;
 *   sourceReference?: string;
 * }} AccountPrivateDoc
 */

/**
 * @typedef {{
 *   enabled?: boolean;
 *   protectedGoogle?: Record<string, string>;
 *   protectedRoles?: Record<string, string>;
 *   enabledAt?: number;
 *   enabledBy?: string;
 * }} AccountPolicyDoc
 */

/**
 * @typedef {{
 *   uid: string;
 *   secretHash?: string;
 *   expiresAt: number;
 *   version: number;
 *   status: string;
 *   consumedAt?: number;
 * }} AccountInvitationDoc
 */

/**
 * @typedef {{
 *   rutHash: string;
 *   uid?: string;
 *   version?: number;
 *   codeHash?: string;
 *   status: string;
 *   attempts: number;
 *   expiresAt: number;
 *   consumedAt?: number;
 * }} AccountRecoveryDoc
 */

const ACCESS = 'hhr_account_access';
const PRIVATE = 'hhr_account_private';
const INDEX = 'hhr_account_ruts';
const INVITES = 'hhr_account_invitations';
const POLICY = 'config/individualAccounts';
/** @type {Readonly<Record<string, string>>} */
const PROTECTED = Object.freeze({
  'daniel.opazo@hospitalhangaroa.cl': 'admin',
  'hospitalizados@hospitalhangaroa.cl': 'nurse_hospital',
});
const SESSION_SECONDS = 12 * 60 * 60;
const INVITE_MS = 60 * 60 * 1000;
const INITIAL_PASSWORD_MS = 24 * 60 * 60 * 1000;
const INITIAL_PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const INITIAL_PASSWORD_PATTERN = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;
const CLEAR_INITIAL_PASSWORD_STATE = Object.freeze({
  initialPasswordEnabled: false,
  initialPasswordHash: null,
  initialPasswordExpiresAt: null,
});
const genericFailure = () =>
  new HttpsError(
    'permission-denied',
    'No se pudo validar el acceso. Revisa tus datos o solicita una nueva activación.'
  );

/**
 * @param {string} value
 * @returns {string}
 */
const digest = value => createHash('sha256').update(value).digest('hex');

const newSecret = () => randomBytes(32).toString('base64url');
const newInitialPassword = () => {
  const bytes = randomBytes(8);
  let chars = '';
  for (let index = 0; index < 8; index += 1) {
    // 256 is an exact multiple of 32, so modulo indexing has zero bias.
    const byte = bytes[index] ?? 0;
    chars += INITIAL_PASSWORD_ALPHABET[byte % INITIAL_PASSWORD_ALPHABET.length];
  }
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
};

/**
 * @param {unknown} value
 * @returns {string | null}
 */
const normalizeInitialPassword = value => {
  if (typeof value !== 'string') return null;
  const candidate = value.trim().toUpperCase();
  return INITIAL_PASSWORD_PATTERN.test(candidate) ? candidate : null;
};

/**
 * @param {string} uid
 * @param {number} version
 * @param {string} code
 * @returns {string}
 */
const hashInitialPassword = (uid, version, code) => digest(`initial:${uid}:${version}:${code}`);

/**
 * @param {string} uid
 * @param {number} version
 * @param {string} code
 * @param {number} at
 * @returns {{
 *   initialPasswordEnabled: true;
 *   initialPasswordHash: string;
 *   initialPasswordExpiresAt: number;
 * }}
 */
const buildInitialPasswordState = (uid, version, code, at) => ({
  initialPasswordEnabled: true,
  initialPasswordHash: hashInitialPassword(uid, version, code),
  initialPasswordExpiresAt: at + INITIAL_PASSWORD_MS,
});

/**
 * @param {unknown} value
 * @returns {string}
 */
const normalizeRut = value => {
  if (typeof value !== 'string' || value.length > 20) throw genericFailure();
  const normalized = value.replace(/[.\s-]/g, '').toUpperCase();
  if (!/^[1-9]\d{6,7}[0-9K]$/.test(normalized)) throw genericFailure();
  const body = normalized.slice(0, -1);
  let sum = 0;
  [...body].reverse().forEach((digit, index) => {
    sum += Number(digit) * (2 + (index % 6));
  });
  const remainder = 11 - (sum % 11);
  const dv = remainder === 11 ? '0' : remainder === 10 ? 'K' : String(remainder);
  if (dv !== normalized.at(-1)) throw genericFailure();
  return `${body}-${dv}`;
};

/**
 * @param {unknown} password
 * @returns {void}
 */
const assertPassword = password => {
  if (
    typeof password !== 'string' ||
    password.length < 6 ||
    password.length > 128 ||
    !/[A-ZÁÉÍÓÚÜÑ]/.test(password) ||
    !/[0-9]/.test(password)
  ) {
    throw new HttpsError(
      'invalid-argument',
      'La clave debe tener de 6 a 128 caracteres, al menos una mayúscula y un número.'
    );
  }
};

/**
 * @param {unknown} value
 * @returns {string}
 */
const normalizeRecoveryEmail = value => {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (
    email.length > 254 ||
    !/^[^\s<>@,;\r\n]+@[^\s<>@,;\r\n]+\.[^\s<>@,;\r\n]+$/.test(email) ||
    email.endsWith('@accounts.hhr.invalid')
  ) {
    throw new HttpsError('invalid-argument', 'Ingresa un correo de recuperación válido.');
  }
  return email;
};

/**
 * @param {AccountAccessDoc | JsonRecord | null | undefined} account
 * @param {AccountCallableContext | null | undefined} context
 * @param {number} [now]
 * @returns {account is AccountAccessDoc}
 */
const hasCurrentAccountSession = (account, context, now = Date.now()) => {
  const token = context?.auth?.token;
  const authTime = token?.auth_time;
  return Boolean(
    account &&
    token &&
    account.status === 'active' &&
    !account.credentialOperation &&
    token.hhrAccountVersion === account.version &&
    typeof authTime === 'number' &&
    Number.isSafeInteger(authTime) &&
    authTime * 1000 <= now + 60000 &&
    now < (authTime + SESSION_SECONDS) * 1000 &&
    token.firebase?.sign_in_provider === 'password'
  );
};

/**
 * @param {AccountPolicyDoc | null | undefined} policy
 * @param {AccountCallableContext | null | undefined} context
 * @returns {string | null}
 */
const protectedRole = (policy, context) => {
  const email = String(context?.auth?.token?.email || '').toLowerCase();
  return policy?.protectedGoogle?.[email] === context?.auth?.uid &&
    context?.auth?.token?.email_verified === true &&
    context?.auth?.token?.firebase?.sign_in_provider === 'google.com'
    ? PROTECTED[email] || null
    : null;
};

/**
 * @param {unknown} error
 * @returns {boolean}
 */
const isAuthUserNotFound = error =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  error.code === 'auth/user-not-found';

/**
 * @param {AccountFirestore} firestore
 * @param {AccountTransaction} transaction
 * @param {string} actorUid
 * @param {string} targetUid
 * @param {string} action
 * @param {number} now
 * @returns {void}
 */
const audit = (firestore, transaction, actorUid, targetUid, action, now) => {
  transaction.create(firestore.collection('hhr_account_audit').doc(), {
    actorUid,
    targetUid,
    action,
    at: now,
  });
};

module.exports = {
  ACCESS,
  PRIVATE,
  INDEX,
  INVITES,
  POLICY,
  PROTECTED,
  SESSION_SECONDS,
  INVITE_MS,
  INITIAL_PASSWORD_MS,
  CLEAR_INITIAL_PASSWORD_STATE,
  genericFailure,
  digest,
  newSecret,
  newInitialPassword,
  normalizeInitialPassword,
  hashInitialPassword,
  buildInitialPasswordState,
  normalizeRut,
  assertPassword,
  normalizeRecoveryEmail,
  hasCurrentAccountSession,
  protectedRole,
  isAuthUserNotFound,
  audit,
  randomUUID,
};
