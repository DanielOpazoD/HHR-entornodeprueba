'use strict';

const {
  applySantiagoCors,
  createRateLimiter,
  createSantiagoHttpFunction,
  resolveRequestClientKey,
} = require('../http/santiagoHttpBoundary');

const POLICY_DOC_PATH = 'hospitals/hanga_roa/settings/eloisaExtensionPolicy';
const MODULE_KEYS = Object.freeze([
  'worklists',
  'chart',
  'evolution',
  'treatment',
  'exams',
  'documents',
  'nursing',
]);

const DEFAULT_POLICY = Object.freeze({
  schemaVersion: 1,
  revision: 0,
  minVersion: '0.48.976',
  medical: Object.freeze({
    worklists: true,
    chart: true,
    evolution: true,
    treatment: true,
    exams: true,
    documents: true,
    nursing: false,
  }),
  nursing: Object.freeze({
    worklists: true,
    chart: true,
    evolution: true,
    treatment: true,
    exams: true,
    documents: true,
    nursing: true,
  }),
  unknown: Object.freeze({
    worklists: true,
    chart: true,
    evolution: false,
    treatment: true,
    exams: true,
    documents: true,
    nursing: false,
  }),
});

/**
 * @param {unknown} raw
 * @param {Record<string, boolean>} fallback
 * @returns {Record<string, boolean>}
 */
const sanitizeRoleModules = (raw, fallback) => {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  /** @type {Record<string, boolean>} */
  const clean = {};
  for (const key of MODULE_KEYS) {
    clean[key] = typeof source[key] === 'boolean' ? source[key] : Boolean(fallback[key]);
  }
  return clean;
};

/**
 * Returns strictly 0-PHI boolean policy data (strips `updatedByUid` and any unknown fields).
 * @param {unknown} data
 */
const sanitizePublicPolicy = data => {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return {
      schemaVersion: DEFAULT_POLICY.schemaVersion,
      revision: DEFAULT_POLICY.revision,
      minVersion: DEFAULT_POLICY.minVersion,
      medical: { ...DEFAULT_POLICY.medical },
      nursing: { ...DEFAULT_POLICY.nursing },
      unknown: { ...DEFAULT_POLICY.unknown },
    };
  }
  const obj = /** @type {Record<string, unknown>} */ (data);
  const revision = Number.isInteger(obj.revision) && Number(obj.revision) >= 0 ? Number(obj.revision) : 0;
  const minVersion =
    typeof obj.minVersion === 'string' && /^[0-9]+\.[0-9]+\.[0-9]+$/.test(obj.minVersion.trim())
      ? obj.minVersion.trim()
      : DEFAULT_POLICY.minVersion;
  return {
    schemaVersion: 1,
    revision,
    minVersion,
    medical: sanitizeRoleModules(obj.medical, DEFAULT_POLICY.medical),
    nursing: sanitizeRoleModules(obj.nursing, DEFAULT_POLICY.nursing),
    unknown: sanitizeRoleModules(obj.unknown, DEFAULT_POLICY.unknown),
  };
};

/**
 * @param {{
 *   getFirestore: () => { doc: (path: string) => { get: () => Promise<{ exists: boolean; data: () => unknown }> } };
 *   isRateLimited?: (key: string) => boolean;
 * }} deps
 */
const createEloisaExtensionPolicyHandler = ({
  getFirestore,
  isRateLimited = createRateLimiter(120, 60_000),
}) => async (req, res) => {
  const { handled } = applySantiagoCors(req, res, {
    methods: 'GET, OPTIONS',
    headers: 'Accept, Content-Type',
  });
  if (handled) return;

  if (String(req.method || 'GET').toUpperCase() !== 'GET') {
    res.set({ Allow: 'GET, OPTIONS' });
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  if (isRateLimited(resolveRequestClientKey(req))) {
    res.set({ 'Retry-After': '60' });
    res.status(429).json({ error: 'Rate limit exceeded' });
    return;
  }

  try {
    const snap = await getFirestore().doc(POLICY_DOC_PATH).get();
    const policy = snap && snap.exists ? sanitizePublicPolicy(snap.data()) : sanitizePublicPolicy(null);
    res.set({
      'Cache-Control': 'public, max-age=60, stale-while-revalidate=300',
      'Referrer-Policy': 'no-referrer',
    });
    res.status(200).json(policy);
  } catch {
    res.set({ 'Cache-Control': 'no-store' });
    res.status(503).json({ error: 'No se pudo consultar la política de módulos.' });
  }
};

/**
 * @param {{ getFirestore: () => { doc: (path: string) => { get: () => Promise<{ exists: boolean; data: () => unknown }> } } }} deps
 */
const createEloisaExtensionPolicyFunction = deps =>
  createSantiagoHttpFunction(createEloisaExtensionPolicyHandler(deps), {
    options: { timeoutSeconds: 15, memory: '256MiB', maxInstances: 10 },
    fallbackError: 'No se pudo consultar la política de módulos.',
  });

module.exports = {
  DEFAULT_POLICY,
  MODULE_KEYS,
  POLICY_DOC_PATH,
  sanitizePublicPolicy,
  createEloisaExtensionPolicyHandler,
  createEloisaExtensionPolicyFunction,
};
