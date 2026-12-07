const { HttpsError } = require('firebase-functions/v2/https');
const {
  assertAssignableRole,
  assertRoleMutationAccess,
  parseRoleMutationRequest,
} = require('./authCallablePolicy');
const { requireAuthenticatedEmail } = require('./authPolicies');
const { sanitizeLogValue } = require('../logging/redaction');
const { createSantiagoCallable } = require('../runtime/santiagoCallable');

const applyRoleClaim = async (adminAuth, uid, role) => {
  const userRecord = await adminAuth.getUser(uid);
  const nextClaims = { ...(userRecord.customClaims || {}) };

  if (role) {
    nextClaims.role = role;
  } else {
    delete nextClaims.role;
  }

  await adminAuth.setCustomUserClaims(uid, nextClaims);
};

const createCheckUserRoleFunction = ({ resolveRoleForEmail }) => {
  const checkUserRoleHandler = async (_data, context) => {
    const email = requireAuthenticatedEmail(context);

    try {
      const role = await resolveRoleForEmail(email, context);
      return { role };
    } catch (error) {
      console.error(
        'Discovery error while resolving user role',
        sanitizeLogValue({ email, error })
      );
      throw new HttpsError('internal', 'Error retrieving account permissions.');
    }
  };

  return createSantiagoCallable(checkUserRoleHandler, {
    memory: '512MiB',
    cpu: 1,
    concurrency: 20,
    maxInstances: 10,
    timeoutSeconds: 60,
  });
};

const createAuthRoleMutationFunctions = ({ auth, helpers }) => {
  const syncCurrentUserRoleClaimHandler = async (_data, context) => {
    const email = requireAuthenticatedEmail(context);
    const authContext = context.auth;
    if (!authContext) {
      throw new HttpsError('unauthenticated', 'Authentication required.');
    }

    try {
      const resolvedRole = await helpers.resolveRoleForEmail(email, context);
      if (authContext.uid.startsWith('hhrn_')) {
        return { role: resolvedRole === 'unauthorized' ? null : resolvedRole, synced: false };
      }
      await applyRoleClaim(
        auth,
        authContext.uid,
        resolvedRole === 'unauthorized' ? null : resolvedRole
      );
      return {
        role: resolvedRole === 'unauthorized' ? null : resolvedRole,
        synced: true,
      };
    } catch (error) {
      console.error('Error syncing role claim for user', sanitizeLogValue({ email, error }));
      throw new HttpsError('internal', 'Failed to sync current user role claim');
    }
  };

  const setUserRoleHandler = async (data, context) => {
    await assertRoleMutationAccess({ context, resolveRoleForEmail: helpers.resolveRoleForEmail });

    if (await helpers.isIndividualAccessEnabled()) {
      throw new HttpsError(
        'permission-denied',
        'Los accesos se gestionan en Usuarios de enfermería.'
      );
    }
    const { rawEmail, rawRole } = parseRoleMutationRequest(data);
    const email = helpers.normalizeEmail(rawEmail);
    const role = helpers.normalizeEmail(rawRole);
    assertAssignableRole(email, role);

    if (email.endsWith('@accounts.hhr.invalid')) {
      throw new HttpsError(
        'permission-denied',
        'Gestiona esta identidad desde Usuarios de enfermería.'
      );
    }

    try {
      const userRecord = await auth.getUserByEmail(email);
      await applyRoleClaim(auth, userRecord.uid, role);
      return { success: true, message: `Role ${role} assigned to ${email}` };
    } catch (error) {
      console.error('Error setting role for user', sanitizeLogValue({ email, error }));
      throw new HttpsError('internal', 'Failed to update user role');
    }
  };

  return {
    setUserRoleSantiago: createSantiagoCallable(setUserRoleHandler, {
      memory: '256MiB',
      concurrency: 1,
      maxInstances: 10,
      timeoutSeconds: 60,
    }),
    syncCurrentUserRoleClaimSantiago: createSantiagoCallable(syncCurrentUserRoleClaimHandler, {
      memory: '256MiB',
      concurrency: 1,
      maxInstances: 10,
      timeoutSeconds: 60,
    }),
  };
};

const createLegacyOnUserCreatedFunction = ({ assignRole }) => {
  // Defer firebase-functions/v1 until the legacy Auth trigger is actually registered.
  const functions = require('firebase-functions/v1');
  return functions.auth.user().onCreate(async user => assignRole(user));
};

const createAuthFunctions = ({ auth, helpers }) => ({
  onUserCreated: createLegacyOnUserCreatedFunction({ assignRole: helpers.assignRole }),
  ...createAuthRoleMutationFunctions({ auth, helpers }),
  checkUserRoleSantiago: createCheckUserRoleFunction({
    resolveRoleForEmail: helpers.resolveRoleForEmail,
  }),
});

module.exports = {
  createAuthFunctions,
  createAuthRoleMutationFunctions,
  createCheckUserRoleFunction,
  createLegacyOnUserCreatedFunction,
};
