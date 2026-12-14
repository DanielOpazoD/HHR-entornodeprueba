const { HttpsError } = require('firebase-functions/v2/https');
const { MANAGED_ASSIGNABLE_ROLES } = require('../auth/authConfig');
const {
  ACCESS,
  CLEAR_INITIAL_PASSWORD_STATE,
  genericFailure,
  isAuthUserNotFound,
  randomUUID,
  newSecret,
} = require('./accountPolicy');
const {
  credentialLock,
  completeCredentialOperation,
  repairCredentialOperation,
  RECOVERY_DELAY_MS,
} = require('./accountCredentialOperation');

/**
 * @typedef {{
 *   name?: unknown;
 *   role?: unknown;
 * }} AccountProfileInput
 * @typedef {{
 *   uid?: unknown;
 *   action?: unknown;
 *   approvalVersion?: unknown;
 *   name?: unknown;
 *   role?: unknown;
 * }} ManageAccountInput
 */

/**
 * @param {AccountProfileInput | null | undefined} data
 * @returns {{ name: string; role: string }}
 */
const accountProfile = data => {
  const name = typeof data?.name === 'string' ? data.name.trim() : '';
  const role = data?.role ?? 'nurse_hospital';
  if (
    name.length < 3 ||
    name.length > 120 ||
    typeof role !== 'string' ||
    !MANAGED_ASSIGNABLE_ROLES.has(role) ||
    role === 'unauthorized'
  )
    throw new HttpsError('invalid-argument', 'Revisa el nombre y selecciona un rol válido.');
  return { name, role };
};

// Old suspensions did not retain their prior state. Only a matching previous Auth
// version proves that the last operation suspended an established password.
/**
 * @param {import('./accountPolicy').AccountAccessDoc} account
 * @param {import('./accountPolicy').AccountAuthUserRecord | null | undefined} user
 * @returns {'active' | 'pending' | 'awaiting_approval' | null}
 */
const resumableStatus = (account, user) => {
  if (
    account.suspendedFrom === 'active' ||
    account.suspendedFrom === 'pending' ||
    account.suspendedFrom === 'awaiting_approval'
  ) {
    return account.suspendedFrom;
  }
  if (account.suspendedFrom) return null;
  const claimVersion = user?.customClaims?.hhrAccountVersion;
  return user?.disabled === true &&
    typeof claimVersion === 'number' &&
    Number.isSafeInteger(claimVersion) &&
    claimVersion === account.version - 1 &&
    user.customClaims?.role === account.role
    ? 'active'
    : null;
};

// Called only after the administration endpoint has verified a recent administrator session.
/**
 * @param {{
 *   auth: import('./accountPolicy').AccountAuth;
 *   firestore: import('./accountPolicy').AccountFirestore;
 *   now: () => number;
 * }} deps
 * @param {ManageAccountInput} data
 * @param {import('./accountPolicy').AccountCallableContext} context
 */
const manageAccountProfile = async ({ auth, firestore, now }, data, context) => {
  const { uid, action } = data;
  if (typeof uid !== 'string' || !/^hhrn_[a-f0-9-]{36}$/.test(uid)) throw genericFailure();
  const actorUid = context.auth?.uid;
  if (typeof action !== 'string' || !actorUid) throw genericFailure();
  const profile = action === 'update' ? accountProfile(data) : null;
  const existingAuth = action === 'enable' ? await auth.getUser(uid) : null;
  if (action === 'repair_reset') await repairCredentialOperation({ auth, firestore, now }, uid);
  const operationId = randomUUID();
  const ref = firestore.collection(ACCESS).doc(uid);
  const at = now();
  const transition = await firestore.runTransaction(async tx => {
    const current = /** @type {import('./accountPolicy').AccountAccessDoc | undefined} */ (
      (await tx.get(ref)).data()
    );
    const retryDelete =
      action === 'delete' &&
      current?.status === 'retired' &&
      (!current.credentialOperation ||
        (typeof current.credentialStartedAt === 'number' &&
          Number.isFinite(current.credentialStartedAt) &&
          at >= current.credentialStartedAt + RECOVERY_DELAY_MS));
    if (
      !current ||
      (!retryDelete &&
        (current.credentialOperation ||
          current.status === 'retired' ||
          ['provisioning', 'setting_password'].includes(current.status)))
    )
      throw genericFailure();
    const version = current.version + 1;
    const reset = action === 'reset' || action === 'repair_reset';
    let status = current.status;
    if (action === 'approve_setup') {
      if (current.status !== 'awaiting_approval' || data.approvalVersion !== current.version)
        throw new HttpsError('failed-precondition', 'La cuenta cambió. Actualiza la lista.', {
          reason: 'setup-stale',
        });
      status = 'active';
    } else if (action === 'enable') {
      const previous = resumableStatus(current, existingAuth);
      if (current.status !== 'suspended' || !previous) throw genericFailure();
      status = previous;
    } else if (reset) status = 'pending';
    else if (action === 'delete') status = 'retired';
    tx.update(ref, {
      ...(profile || {}),
      status,
      version,
      updatedAt: at,
      operationId,
      // Approval is bound to this version and cannot survive a profile edit.
      ...CLEAR_INITIAL_PASSWORD_STATE,
      ...(action === 'delete' ? { deletedAt: at } : {}),
      ...credentialLock(operationId, at),
    });
    const auditRef = firestore.collection('hhr_account_audit').doc();
    tx.create(auditRef, {
      actorUid,
      targetUid: uid,
      action,
      at,
      ...(profile
        ? {
            previousName: current.name,
            previousRole: current.role,
            name: profile.name,
            role: profile.role,
          }
        : {}),
    });
    return { ...current, ...(profile || {}), status, version, reset };
  });
  // Any uncertain provider result leaves the account locked and inaccessible for repair.
  if (action === 'delete') {
    try {
      await auth.deleteUser(uid);
    } catch (error) {
      if (!isAuthUserNotFound(error)) throw error;
    }
    await completeCredentialOperation(firestore, uid, operationId);
    return { success: true };
  }
  await auth.revokeRefreshTokens(uid);
  await auth.updateUser(uid, {
    ...(profile ? { displayName: profile.name } : {}),
    ...(transition.reset ? { disabled: true, password: newSecret() } : {}),
    ...(action === 'enable' || action === 'approve_setup'
      ? { disabled: transition.status !== 'active' }
      : {}),
  });
  await auth.setCustomUserClaims(uid, {
    hhrAccountVersion: transition.version,
    role: transition.role,
  });
  const valid = await firestore.runTransaction(async tx => {
    const current = /** @type {import('./accountPolicy').AccountAccessDoc | undefined} */ (
      (await tx.get(ref)).data()
    );
    if (current?.credentialOperation !== operationId) throw genericFailure();
    if (current.version !== transition.version || current.status !== transition.status)
      return false;
    tx.update(ref, {
      credentialOperation: null,
      credentialStartedAt: null,
    });
    return true;
  });
  if (!valid) {
    await auth.updateUser(uid, { disabled: true });
    await completeCredentialOperation(firestore, uid, operationId);
    throw genericFailure();
  }
  return { success: true };
};
module.exports = { accountProfile, manageAccountProfile, resumableStatus };
