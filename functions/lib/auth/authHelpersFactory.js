const { POLICY } = require('../accounts/accountPolicy');
const {
  isIndividualAccountCaller,
  resolveIndividualAccountRole,
} = require('../accounts/accountAccess');
const { GENERAL_LOGIN_ROLES } = require('./authConfig');
const { normalizeEmail } = require('./authEmailUtils');
const { sanitizeLogValue } = require('../logging/redaction');

const DEFAULT_ROLES_CACHE_TTL_MS = 20_000;

/**
 * @param {{
 *   firestore: FirestoreDatabaseLike;
 *   rolesCacheTtlMs?: number;
 *   now?: () => number;
 * }} deps
 */
const createAuthHelpers = ({
  firestore,
  rolesCacheTtlMs = DEFAULT_ROLES_CACHE_TTL_MS,
  now = Date.now,
}) => {
  /** @type {{ doc: FirestoreDocumentSnapshotLike; expiresAt: number } | null} */
  let cachedRolesDoc = null;

  /** @param {boolean} bypassCache */
  const readRolesDoc = async bypassCache => {
    const currentMs = now();
    if (
      !bypassCache &&
      rolesCacheTtlMs > 0 &&
      cachedRolesDoc &&
      cachedRolesDoc.expiresAt > currentMs
    ) {
      return cachedRolesDoc.doc;
    }
    const doc = await firestore.collection('config').doc('roles').get();
    if (rolesCacheTtlMs > 0) {
      cachedRolesDoc = { doc, expiresAt: now() + rolesCacheTtlMs };
    }
    return doc;
  };

  /** @type {ResolveRoleForEmailFn} */
  const resolveRoleForEmail = async (email, context, options) => {
    const cleanEmail = normalizeEmail(email);
    const bypassRolesCache = Boolean(options?.bypassRolesCache);
    const individualRolePromise = resolveIndividualAccountRole(firestore, context);
    const shouldPrefetchRoles =
      Boolean(cleanEmail) && Boolean(context?.auth?.uid) && !isIndividualAccountCaller(context);
    const prefetchedRolesPromise = shouldPrefetchRoles
      ? readRolesDoc(bypassRolesCache).then(
          /** @param {FirestoreDocumentSnapshotLike} doc */
          doc => /** @type {const} */ ({ ok: true, doc }),
          /** @param {unknown} error */
          error => /** @type {const} */ ({ ok: false, error })
        )
      : null;

    const individualRole = await individualRolePromise;
    if (individualRole !== null) return individualRole;
    if (!cleanEmail) return 'unauthorized';

    try {
      let roleDoc;
      if (prefetchedRolesPromise) {
        const prefetched = await prefetchedRolesPromise;
        if (!prefetched.ok) throw prefetched.error;
        roleDoc = prefetched.doc;
      } else {
        roleDoc = await readRolesDoc(bypassRolesCache);
      }
      if (roleDoc.exists) {
        const rolesMap = roleDoc.data() || {};
        const resolvedRole = rolesMap[cleanEmail];
        if (typeof resolvedRole === 'string' && resolvedRole.trim()) {
          return resolvedRole;
        }
      }
    } catch (error) {
      console.warn(
        'resolveRoleForEmail dynamic lookup failed',
        sanitizeLogValue({ email: cleanEmail, error })
      );
      // Only a role read that succeeded can deny. Callers stay closed and report the failure.
      throw error;
    }

    return 'unauthorized';
  };

  /** @param {CallableContextLike | undefined} context */
  const hasCallableClinicalAccess = async context => {
    if (!context?.auth) return false;

    const callerEmail = normalizeEmail(context.auth.token?.email);
    if (!callerEmail) return false;
    const resolvedRole = await resolveRoleForEmail(callerEmail, context);
    return Boolean(resolvedRole && GENERAL_LOGIN_ROLES.has(resolvedRole));
  };

  return {
    normalizeEmail,
    resolveRoleForEmail,
    hasCallableClinicalAccess,
    isIndividualAccessEnabled: async () =>
      (await firestore.doc(POLICY).get()).data()?.enabled === true,
  };
};

module.exports = {
  createAuthHelpers,
};
