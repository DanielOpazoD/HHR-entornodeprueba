const { isAdminRole } = require('../auth/rolePredicates');

const MAX_EMAIL_RECIPIENTS = 25;
const MAX_EMAIL_LENGTH = 254;
const EMAIL_ADDRESS_REGEX = /^[^\s<>@,;\r\n]+@[^\s<>@,;\r\n]+\.[^\s<>@,;\r\n]+$/;
const RECIPIENT_LIST_CACHE_TTL_MS = 60_000;

const DEFAULT_CENSUS_EMAIL_DOMAINS = Object.freeze([
  'hospitalhangaroa.cl',
  'minsal.cl',
  'salud.gob.cl',
  'redsalud.gob.cl',
  'ssmo.cl',
]);

const DEFAULT_FUGA_EMAIL_DOMAINS = Object.freeze([
  ...DEFAULT_CENSUS_EMAIL_DOMAINS,
  'carabineros.cl',
  'minpublico.cl',
  'investigaciones.cl',
  'pdi.cl',
]);

/** @param {unknown} value */
const normalizeEmailAddress = value =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

/** @param {unknown} value */
const isValidEmailAddress = value => {
  const normalized = normalizeEmailAddress(value);
  return (
    normalized.length > 0 &&
    normalized.length <= MAX_EMAIL_LENGTH &&
    EMAIL_ADDRESS_REGEX.test(normalized)
  );
};

/** @param {unknown} raw */
const parseDomainList = raw =>
  String(raw || '')
    .split(/[;,\s]+/)
    .map(item => item.trim().toLowerCase().replace(/^@/, ''))
    .filter(domain => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain));

/**
 * @param {Record<string, string | undefined> | undefined} env
 * @param {string} envKey
 * @param {readonly string[]} defaults
 */
const resolveAllowedDomains = (env, envKey, defaults) => {
  const configured = [
    ...parseDomainList(env?.[envKey]),
    ...parseDomainList(env?.HHR_ALLOWED_EMAIL_DOMAINS),
  ];
  return new Set(configured.length > 0 ? [...defaults, ...configured] : defaults);
};

/**
 * @param {unknown} rawRecipients
 * @param {{ maxRecipients?: number }} [options]
 * @returns {{ ok: true, recipients: string[] } | { ok: false, error: string }}
 */
const validateRecipientList = (rawRecipients, { maxRecipients = MAX_EMAIL_RECIPIENTS } = {}) => {
  if (!Array.isArray(rawRecipients)) {
    return { ok: false, error: 'La lista de destinatarios no es válida.' };
  }
  const deduplicated = [];
  const seen = new Set();
  for (const item of rawRecipients) {
    if (typeof item !== 'string') {
      return { ok: false, error: 'Uno o más correos destinatarios no son válidos.' };
    }
    const normalized = normalizeEmailAddress(item);
    if (!isValidEmailAddress(normalized)) {
      return { ok: false, error: 'Uno o más correos destinatarios no son válidos.' };
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      deduplicated.push(normalized);
    }
  }
  if (deduplicated.length === 0) {
    return { ok: false, error: 'Debes ingresar al menos un correo destinatario válido.' };
  }
  if (deduplicated.length > maxRecipients) {
    return {
      ok: false,
      error: `El máximo permitido es de ${maxRecipients} destinatarios por envío.`,
    };
  }
  return { ok: true, recipients: deduplicated };
};

/**
 * @param {{
 *   firestore?: FirestoreDatabaseLike | null;
 *   getFirestore?: (() => FirestoreDatabaseLike | null) | null;
 *   ttlMs?: number;
 *   now?: () => number;
 * }} options
 */
const createConfiguredRecipientListLoader = ({
  firestore = null,
  getFirestore = null,
  ttlMs = RECIPIENT_LIST_CACHE_TTL_MS,
  now = Date.now,
}) => {
  /** @type {Set<string> | null} */
  let cachedEmails = null;
  let expiresAt = 0;

  return async () => {
    const db = firestore || (typeof getFirestore === 'function' ? getFirestore() : null);
    if (!db) return new Set();
    const current = now();
    if (cachedEmails && current < expiresAt) return cachedEmails;
    try {
      const snapshot = await db.collection('emailRecipientLists').limit(100).get();
      /** @type {Set<string>} */
      const emails = new Set();
      snapshot.forEach?.(
        /** @param {FirestoreDocumentSnapshotLike} doc */ doc => {
          const list = doc.data()?.recipients;
          if (!Array.isArray(list)) return;
          for (const item of list) {
            if (isValidEmailAddress(item)) emails.add(normalizeEmailAddress(item));
          }
        }
      );
      cachedEmails = emails;
      expiresAt = current + ttlMs;
      return emails;
    } catch {
      return cachedEmails || new Set();
    }
  };
};

/**
 * @param {string} email
 * @param {Iterable<string>} allowedDomains
 */
const isDomainAllowed = (email, allowedDomains) => {
  const atIndex = email.lastIndexOf('@');
  if (atIndex < 0) return false;
  const domain = email.slice(atIndex + 1);
  for (const allowed of allowedDomains) {
    if (domain === allowed || domain.endsWith(`.${allowed}`)) return true;
  }
  return false;
};

/**
 * @param {{
 *   recipients: string[];
 *   role: string | null | undefined;
 *   allowedDomains: Iterable<string>;
 *   allowedExactEmails?: Set<string>;
 * }} input
 */
const evaluateRecipientPolicy = ({
  recipients,
  role,
  allowedDomains,
  allowedExactEmails = new Set(),
}) => {
  if (isAdminRole(role)) {
    return { allowed: true, disallowed: [] };
  }
  const disallowed = recipients.filter(
    email => !allowedExactEmails.has(email) && !isDomainAllowed(email, allowedDomains)
  );
  return { allowed: disallowed.length === 0, disallowed };
};

const UNAUTHORIZED_RECIPIENTS_MESSAGE =
  'Uno o más destinatarios no pertenecen a listas ni dominios institucionales autorizados. Solicita autorización a un administrador.';

/**
 * @param {{
 *   recipients: string[],
 *   role: string,
 *   env: Record<string, string | undefined>,
 *   envKey: string,
 *   defaultDomains: readonly string[],
 *   extraExactEmails?: Iterable<string>,
 *   loadConfiguredListEmails: () => Promise<Iterable<string>>,
 * }} options
 * @returns {Promise<{ allowed: true } | { allowed: false, error: string }>}
 */
const assertAllowedMailRecipients = async ({
  recipients,
  role,
  env,
  envKey,
  defaultDomains,
  extraExactEmails = [],
  loadConfiguredListEmails,
}) => {
  if (isAdminRole(role)) return { allowed: true };
  const allowedDomains = resolveAllowedDomains(env, envKey, defaultDomains);
  const allowedExactEmails = new Set([...extraExactEmails, ...(await loadConfiguredListEmails())]);
  const policy = evaluateRecipientPolicy({
    recipients,
    role,
    allowedDomains,
    allowedExactEmails,
  });
  return policy.allowed
    ? { allowed: true }
    : { allowed: false, error: UNAUTHORIZED_RECIPIENTS_MESSAGE };
};

module.exports = {
  DEFAULT_CENSUS_EMAIL_DOMAINS,
  DEFAULT_FUGA_EMAIL_DOMAINS,
  EMAIL_ADDRESS_REGEX,
  MAX_EMAIL_RECIPIENTS,
  assertAllowedMailRecipients,
  createConfiguredRecipientListLoader,
  evaluateRecipientPolicy,
  isValidEmailAddress,
  normalizeEmailAddress,
  resolveAllowedDomains,
  validateRecipientList,
};
