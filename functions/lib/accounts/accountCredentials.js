const { resolveCurrentIndividualAccountRole } = require('./accountAccess');
const { timingSafeEqual } = require('node:crypto');
const logger = require('firebase-functions/logger');
const { beginInitialPassword } = require('./accountInitialPassword');
const {
  ACCESS,
  PRIVATE,
  INDEX,
  INVITES,
  CLEAR_INITIAL_PASSWORD_STATE,
  genericFailure,
  normalizeRut,
  assertPassword,
  normalizeRecoveryEmail,
  hasCurrentAccountSession,
  digest,
  randomUUID,
  audit,
} = require('./accountPolicy');
const { rateLimit, verifyPassword } = require('./accountTransport');
const { credentialLock, completeCredentialOperation } = require('./accountCredentialOperation');

/**
 * @typedef {{
 *   auth: import('./accountPolicy').AccountAuth;
 *   firestore: import('./accountPolicy').AccountFirestore;
 *   now?: () => number;
 *   passwordVerifier?: import('./accountTransport').PasswordVerifierFn;
 * }} AccountCredentialsDependencies
 * @typedef {{
 *   recoveryEmail?: unknown;
 *   activationToken?: unknown;
 *   rut?: unknown;
 *   password?: unknown;
 * }} ActivateAccountInput
 * @typedef {{
 *   rut?: unknown;
 *   password?: unknown;
 *   apiKey?: unknown;
 *   warmup?: unknown;
 * }} SignInWithRutInput
 * @typedef {{
 *   password?: unknown;
 *   currentPassword?: unknown;
 *   apiKey?: unknown;
 * }} ChangeAccountPasswordInput
 */

/**
 * @param {AccountCredentialsDependencies} deps
 */
const createAccountCredentials = ({
  auth,
  firestore,
  now = Date.now,
  passwordVerifier = verifyPassword,
}) => {
  /**
   * @param {string} uid
   * @param {number} version
   * @returns {Promise<void>}
   */
  const publishVersion = async (uid, version) => {
    const account = /** @type {import('./accountPolicy').AccountAccessDoc | undefined} */ (
      (await firestore.collection(ACCESS).doc(uid).get()).data()
    );
    if (!account) throw genericFailure();
    await auth.setCustomUserClaims(uid, { hhrAccountVersion: version, role: account.role });
  };

  /**
   * @param {string} uid
   * @param {string} operationId
   * @param {string} password
   * @param {number} version
   * @param {boolean} registration
   */
  const savePassword = async (uid, operationId, password, version, registration) => {
    const ref = firestore.collection(ACCESS).doc(uid);
    // Serialize credential changes across activation/recovery. A suspension can revoke
    // immediately, but a new activation cannot race a still-running Auth write.
    try {
      await auth.updateUser(uid, { password, disabled: registration });
      await auth.revokeRefreshTokens(uid);
      if (!registration) await publishVersion(uid, version);
    } catch {
      // An uncertain provider result keeps the credential lock and access closed.
      // Operational repair must confirm the Auth write before issuing a fresh invitation.
      throw genericFailure();
    }
    const activated = await firestore.runTransaction(async tx => {
      const current = /** @type {import('./accountPolicy').AccountAccessDoc | undefined} */ (
        (await tx.get(ref)).data()
      );
      if (current?.credentialOperation !== operationId) throw genericFailure();
      const valid =
        current.operationId === operationId &&
        current.version === version &&
        current.status === 'setting_password';
      tx.update(ref, {
        status: valid
          ? registration
            ? 'awaiting_approval'
            : 'active'
          : current.status === 'setting_password'
            ? 'suspended'
            : current.status,
        ...(valid ? { credentialOperation: null, credentialStartedAt: null } : {}),
        updatedAt: now(),
      });
      audit(
        firestore,
        tx,
        uid,
        uid,
        valid
          ? registration
            ? 'registration_submitted'
            : 'password_established'
          : 'password_operation_revoked',
        now()
      );
      return valid;
    });
    if (!activated) {
      // Keep the lock until the last provider mutation finishes, so a new activation cannot race it.
      await auth.updateUser(uid, { disabled: true });
      await completeCredentialOperation(firestore, uid, operationId);
      throw genericFailure();
    }
  };

  /**
   * @param {string} uid
   * @param {string} operationId
   * @param {string} password
   * @param {number} version
   */
  const finalizePassword = async (uid, operationId, password, version) => {
    await savePassword(uid, operationId, password, version, false);
    return { credentialEmail: `${uid}@accounts.hhr.invalid` };
  };

  /**
   * @param {ActivateAccountInput | null | undefined} data
   * @param {import('./accountPolicy').AccountCallableContext} context
   * @returns {Promise<{ awaitingApproval: true }>}
   */
  const activateAccount = async (data, context) => {
    const recoveryEmail = normalizeRecoveryEmail(data?.recoveryEmail);
    const rawToken = typeof data?.activationToken === 'string' ? data.activationToken : '';
    const [id, secret] = rawToken.split('.');
    if (
      !id ||
      !secret ||
      !/^[a-f0-9-]{36}$/.test(id) ||
      !/^[A-Za-z0-9_-]{43}$/.test(secret) ||
      rawToken.length !== 80
    )
      throw genericFailure();
    await rateLimit(firestore, context, `invitation:${id}`);
    const inviteRef = firestore.collection(INVITES).doc(id);
    const operationId = randomUUID();
    const claimed = await firestore.runTransaction(async tx => {
      const invite = /** @type {import('./accountPolicy').AccountInvitationDoc | undefined} */ (
        (await tx.get(inviteRef)).data()
      );
      if (
        !invite ||
        (invite.status !== 'registration' &&
          !(
            invite.status === 'issued' &&
            typeof invite.expiresAt === 'number' &&
            invite.expiresAt > now()
          )) ||
        typeof invite.secretHash !== 'string' ||
        invite.secretHash.length !== 64 ||
        !timingSafeEqual(Buffer.from(digest(secret)), Buffer.from(invite.secretHash))
      )
        throw genericFailure();
      const accessRef = firestore.collection(ACCESS).doc(invite.uid);
      const account = /** @type {import('./accountPolicy').AccountAccessDoc | undefined} */ (
        (await tx.get(accessRef)).data()
      );
      const privateData = /** @type {import('./accountPolicy').AccountPrivateDoc | undefined} */ (
        (await tx.get(firestore.collection(PRIVATE).doc(invite.uid))).data()
      );
      if (normalizeRut(data?.rut) !== privateData?.rut) throw genericFailure();
      assertPassword(data?.password);
      if (account?.status !== 'pending' || account.version !== invite.version)
        throw genericFailure();
      tx.update(inviteRef, { status: 'consumed', consumedAt: now() });
      tx.update(accessRef, {
        status: 'setting_password',
        ...CLEAR_INITIAL_PASSWORD_STATE,
        operationId,
        ...credentialLock(operationId, now()),
      });
      tx.update(firestore.collection(PRIVATE).doc(invite.uid), { recoveryEmail });
      return { uid: invite.uid, version: invite.version };
    });
    if (typeof data?.password !== 'string') throw genericFailure();
    // Consumed before the external Auth write; crashes fail closed until an admin repairs the operation.
    // All registration paths, including previously issued invitations, require approval.
    await savePassword(claimed.uid, operationId, data.password, claimed.version, true);
    return { awaitingApproval: true };
  };

  let firestoreStarted = false;

  /**
   * @param {SignInWithRutInput | null | undefined} data
   * @param {import('./accountPolicy').AccountCallableContext} context
   */
  const signInWithRut = async (data, context) => {
    if (data?.warmup === true) {
      if (Object.keys(data).length !== 1) throw genericFailure();
      if (!firestoreStarted) {
        // One fixed, non-clinical read per instance. Real sign-ins never wait for it.
        firestoreStarted = true;
        await firestore.doc('hhr_runtime/login').get();
      }
      return null;
    }
    const startedAt = performance.now();
    const rut = normalizeRut(data?.rut);
    firestoreStarted = true;
    /** @type {import('./accountTransport').RateLimitTimings} */
    const limitTimings = {};
    const uid = /** @type {string | undefined} */ (
      (
        await rateLimit(
          firestore,
          context,
          digest(rut),
          firestore.collection(INDEX).doc(digest(rut)),
          limitTimings
        )
      )?.data()?.uid
    );
    const limitsCheckedAt = performance.now();
    const initial = await beginInitialPassword({
      firestore,
      uid,
      rut,
      password: data?.password,
    });
    if (initial) return initial;
    const setupCheckedAt = performance.now();
    // Unknown accounts take the same password-provider path and return the same public error.
    const email = `${uid || 'unknown-account'}@accounts.hhr.invalid`;
    const verifiedSession = await passwordVerifier({
      auth,
      email,
      password: data?.password,
      apiKey: data?.apiKey,
      returnVerifiedSession: true,
    });
    if (!uid || uid !== verifiedSession.uid) throw genericFailure();
    const passwordCheckedAt = performance.now();
    const account = (await firestore.collection(ACCESS).doc(uid).get()).data();
    const role = resolveCurrentIndividualAccountRole(account, { auth: verifiedSession }, now());
    if (role === 'unauthorized' || !role) throw genericFailure();
    const accessCheckedAt = performance.now();
    try {
      logger.info('rut_sign_in_timing', {
        rateLimitMs: Math.round(limitsCheckedAt - startedAt),
        rateLimitAttempts: limitTimings.attempts,
        rateLimitBeforeReadMs: limitTimings.beforeReadMs,
        rateLimitReadMs: limitTimings.readMs,
        rateLimitAfterReadMs: limitTimings.afterReadMs,
        initialPasswordMs: Math.round(setupCheckedAt - limitsCheckedAt),
        passwordVerificationMs: Math.round(passwordCheckedAt - setupCheckedAt),
        passwordRequestMs: verifiedSession.timings?.passwordRequestMs,
        revocationCheckMs: verifiedSession.timings?.revocationCheckMs,
        accountAccessMs: Math.round(accessCheckedAt - passwordCheckedAt),
        totalMs: Math.round(accessCheckedAt - startedAt),
      });
    } catch {
      // The timing report must not change the result of a successful sign-in.
    }
    // Claims are published only by serialized credential/admin transitions.
    // A delayed login must not overwrite a newer password/revocation version.
    return { credentialEmail: email, uid, role };
  };

  /**
   * @param {ChangeAccountPasswordInput | null | undefined} data
   * @param {import('./accountPolicy').AccountCallableContext} context
   * @returns {Promise<{ credentialEmail: string }>}
   */
  const changeAccountPassword = async (data, context) => {
    const uid = context?.auth?.uid;
    if (!uid) throw genericFailure();
    await rateLimit(firestore, context, `password:${uid}`);
    const ref = firestore.collection(ACCESS).doc(uid);
    const account = (await ref.get()).data();
    if (!hasCurrentAccountSession(account, context, now())) throw genericFailure();
    assertPassword(data?.password);
    const nextPassword = data?.password;
    if (typeof nextPassword !== 'string') throw genericFailure();
    const verifiedUid = await passwordVerifier({
      auth,
      email: `${uid}@accounts.hhr.invalid`,
      password: data?.currentPassword,
      apiKey: data?.apiKey,
    });
    if (verifiedUid !== uid) throw genericFailure();
    const operationId = randomUUID();
    const version = await firestore.runTransaction(async tx => {
      const current = (await tx.get(ref)).data();
      if (!hasCurrentAccountSession(current, context, now())) throw genericFailure();
      const nextVersion = current.version + 1;
      tx.update(ref, {
        version: nextVersion,
        status: 'setting_password',
        operationId,
        ...credentialLock(operationId, now()),
      });
      return nextVersion;
    });
    return finalizePassword(uid, operationId, nextPassword, version);
  };
  return { activateAccount, signInWithRut, changeAccountPassword, finalizePassword };
};

module.exports = { createAccountCredentials };
