const { accountProfile, manageAccountProfile, resumableStatus } = require('./accountManagement');
const { isAdminRole } = require('../auth/rolePredicates');
const { HOSPITAL_ID } = require('../runtime/runtimeConfig');
const { HttpsError } = require('firebase-functions/v2/https');
const {
  credentialLock,
  completeCredentialOperation,
  repairCredentialOperation,
} = require('./accountCredentialOperation');
const {
  ACCESS,
  PRIVATE,
  INDEX,
  INVITES,
  POLICY,
  PROTECTED,
  INVITE_MS,
  CLEAR_INITIAL_PASSWORD_STATE,
  genericFailure,
  normalizeRut,
  newSecret,
  digest,
  randomUUID,
  isAuthUserNotFound,
  audit,
} = require('./accountPolicy');

/**
 * @typedef {{
 *   auth: import('./accountPolicy').AccountAuth;
 *   firestore: import('./accountPolicy').AccountFirestore;
 *   helpers: {
 *     resolveRoleForEmail: (
 *       email: string | undefined,
 *       context?: import('./accountPolicy').AccountCallableContext
 *     ) => Promise<string | null | undefined>;
 *   };
 *   now?: () => number;
 * }} AccountAdministrationDependencies
 * @typedef {{
 *   rut?: unknown;
 *   name?: unknown;
 *   role?: unknown;
 *   identityVerified?: unknown;
 *   sourceReference?: unknown;
 * }} CreateAccountInput
 */

/**
 * @param {AccountAdministrationDependencies} deps
 */
const createAccountAdministration = ({ auth, firestore, helpers, now = Date.now }) => {
  /**
   * @param {import('./accountPolicy').AccountCallableContext | null | undefined} context
   * @param {boolean} [requireRecent]
   */
  const assertAdmin = async (context, requireRecent = true) => {
    const email = context?.auth?.token?.email;
    if (!context?.auth || !isAdminRole(await helpers.resolveRoleForEmail(email, context))) {
      throw new HttpsError('permission-denied', 'Se requiere una sesión administradora vigente.');
    }
    const token = context.auth.token;
    if (!token) throw genericFailure();
    if (
      typeof token.auth_time !== 'number' ||
      !Number.isFinite(token.auth_time) ||
      token.auth_time <= 0 ||
      token.auth_time > now() / 1000 + 60
    ) {
      throw new HttpsError('unauthenticated', 'Sesión no válida.');
    }
    const writeUntil = (token.auth_time + 900) * 1000;
    if (requireRecent && now() > writeUntil) {
      throw new HttpsError('failed-precondition', 'Vuelve a ingresar para administrar accesos.', {
        reason: 'recent-login',
      });
    }
    return { uid: context.auth.uid, token, writeUntil };
  };

  /**
   * @param {unknown} uid
   * @param {import('./accountPolicy').AccountCallableContext} context
   */
  const issueInvitation = async (uid, context) => {
    if (typeof uid !== 'string' || !/^hhrn_[a-f0-9-]{36}$/.test(uid)) throw genericFailure();
    const actorUid = context.auth?.uid;
    if (!actorUid) throw genericFailure();
    const id = randomUUID();
    const secret = newSecret();
    const at = now();
    const ref = firestore.collection(ACCESS).doc(uid);
    await firestore.runTransaction(async tx => {
      const account = /** @type {import('./accountPolicy').AccountAccessDoc | undefined} */ (
        (await tx.get(ref)).data()
      );
      if (
        !account ||
        account.credentialOperation ||
        ['retired', 'setting_password'].includes(account.status)
      )
        throw genericFailure();
      const version = account.version + 1;
      tx.update(ref, {
        status: 'pending',
        ...CLEAR_INITIAL_PASSWORD_STATE,
        version,
        updatedAt: at,
        operationId: id,
        ...credentialLock(id, at),
      });
      tx.create(firestore.collection(INVITES).doc(id), {
        uid,
        secretHash: digest(secret),
        expiresAt: at + INVITE_MS,
        expireAt: new Date(at + INVITE_MS + 24 * 60 * 60 * 1000),
        version,
        status: 'issued',
      });
      audit(firestore, tx, actorUid, uid, 'invitation_issued', at);
    });
    // The version change denies already-issued HHR tokens even if Auth is unavailable.
    await auth.revokeRefreshTokens(uid);
    await auth.updateUser(uid, { disabled: true });
    const current = await completeCredentialOperation(firestore, uid, id);
    if (current.operationId !== id || current.status !== 'pending') throw genericFailure();
    return { activationToken: `${id}.${secret}`, expiresAt: at + INVITE_MS };
  };

  /**
   * @param {CreateAccountInput | null | undefined} data
   * @param {import('./accountPolicy').AccountCallableContext} context
   */
  const createAccount = async (data, context) => {
    const adminAuth = await assertAdmin(context);
    const rut = normalizeRut(data?.rut);
    const { name, role } = accountProfile(data);
    if (name.length < 3 || name.length > 120 || data?.identityVerified !== true) {
      throw new HttpsError(
        'invalid-argument',
        'Verifica el RUT y nombre con el funcionario antes de habilitarlo.'
      );
    }
    const sourceReference =
      typeof data?.sourceReference === 'string' && data.sourceReference.trim()
        ? data.sourceReference.trim().slice(0, 120)
        : 'Verificación individual por administrador';
    const uid = `hhrn_${randomUUID()}`;
    const index = firestore.collection(INDEX).doc(digest(rut));
    const at = now();
    const operationId = randomUUID();
    await firestore.runTransaction(async tx => {
      if ((await tx.get(index)).exists)
        throw new HttpsError('already-exists', 'El RUT ya tiene una cuenta; revisa su estado.');
      tx.create(index, { uid });
      tx.create(firestore.collection(ACCESS).doc(uid), {
        name,
        role,
        hospitalId: HOSPITAL_ID,
        status: 'provisioning',
        operationId,
        ...credentialLock(operationId, at),
        version: 1,
        createdAt: at,
        updatedAt: at,
      });
      tx.create(firestore.collection(PRIVATE).doc(uid), {
        rut,
        verifiedBy: adminAuth.uid,
        verifiedAt: at,
        sourceReference,
      });
      audit(firestore, tx, adminAuth.uid, uid, 'account_created', at);
    });
    // Opaque internal email: no RUT or personal mailbox is exposed by Firebase tokens.
    await auth.createUser({
      uid,
      email: `${uid}@accounts.hhr.invalid`,
      displayName: name,
      password: newSecret(),
      disabled: true,
    });
    const provisioned = await firestore.runTransaction(async tx => {
      const ref = firestore.collection(ACCESS).doc(uid);
      const current = /** @type {import('./accountPolicy').AccountAccessDoc | undefined} */ (
        (await tx.get(ref)).data()
      );
      if (current?.credentialOperation !== operationId) throw genericFailure();
      const valid =
        current.operationId === operationId &&
        current.status === 'provisioning' &&
        current.version === 1;
      // Suspension/retirement during Auth creation must survive its late completion.
      tx.update(ref, {
        ...(valid ? { status: 'pending' } : {}),
        credentialOperation: null,
        credentialStartedAt: null,
      });
      return valid;
    });
    if (!provisioned) throw genericFailure();
    return {
      uid,
      username: rut.replace('-', '').toLowerCase(),
      initialPasswordRequired: true,
    };
  };

  /**
   * @param {unknown} _data
   * @param {import('./accountPolicy').AccountCallableContext} context
   */
  const listAccounts = async (_data, context) => {
    const { writeUntil } = await assertAdmin(context, false);
    const snapshot = await firestore.collection(ACCESS).limit(501).get();
    if (snapshot.size > 500)
      throw new HttpsError(
        'resource-exhausted',
        'El padrón requiere paginación antes de ampliarse.'
      );
    const privateRefs = snapshot.docs.map(doc => firestore.collection(PRIVATE).doc(doc.id));
    /** @type {Map<string, import('./accountPolicy').AccountPrivateDoc | undefined>} */
    const privateByUid = new Map();
    if (privateRefs.length > 0) {
      /** @type {import('./accountPolicy').AccountDocumentSnapshot[]} */
      let privateSnapshots;
      if (typeof firestore.getAll === 'function') {
        privateSnapshots = [];
        for (let offset = 0; offset < privateRefs.length; offset += 200) {
          const chunk = privateRefs.slice(offset, offset + 200);
          privateSnapshots.push(...(await firestore.getAll(...chunk)));
        }
      } else {
        privateSnapshots = await Promise.all(privateRefs.map(ref => ref.get()));
      }
      for (const privateSnap of privateSnapshots) {
        privateByUid.set(
          privateSnap.id,
          /** @type {import('./accountPolicy').AccountPrivateDoc | undefined} */ (
            privateSnap.data()
          )
        );
      }
    }

    const [accounts, policyDoc, auditSnap] = await Promise.all([
      Promise.all(
        snapshot.docs.map(async doc => {
          const privateData = privateByUid.get(doc.id);
          const accountData = /** @type {import('./accountPolicy').AccountAccessDoc} */ (
            doc.data()
          );
          const { name, status, role, createdAt, updatedAt, credentialOperation } = accountData;
          /** @type {import('./accountPolicy').AccountAuthUserRecord | null} */
          let suspendedAuth = null;
          if (status === 'suspended' && !credentialOperation && !accountData.suspendedFrom) {
            try {
              suspendedAuth = await auth.getUser(doc.id);
            } catch (error) {
              if (!isAuthUserNotFound(error)) throw error;
            }
          }
          return {
            uid: doc.id,
            name,
            status,
            role,
            approvalVersion: status === 'awaiting_approval' ? accountData.version : null,
            createdAt,
            updatedAt,
            rut: privateData?.rut || '',
            recoveryEmail: privateData?.recoveryEmail || '',
            requiresInitialPasswordOnEnable:
              status === 'suspended' && accountData.suspendedFrom === 'pending',
            canEnable:
              status === 'suspended' &&
              !credentialOperation &&
              Boolean(resumableStatus(accountData, suspendedAuth)),
            deletedAt: accountData.deletedAt || null,
            recoveryRequired: Boolean(credentialOperation) || status === 'provisioning',
          };
        })
      ),
      firestore.doc(POLICY).get(),
      firestore.collection('hhr_account_audit').orderBy('at', 'desc').limit(20).get(),
    ]);
    return {
      accounts,
      writeUntil,
      individualOnly: policyDoc.data()?.enabled === true,
      recentAudit: auditSnap.docs.map(doc => ({ id: doc.id, ...doc.data() })),
    };
  };

  /**
   * @param {import('./accountManagement').ManageAccountInput | null | undefined} data
   * @param {import('./accountPolicy').AccountCallableContext} context
   */
  const manageAccount = async (data, context) => {
    const adminAuth = await assertAdmin(context);
    const { uid, action } = data || {};
    if (uid === adminAuth.uid) {
      throw new HttpsError('permission-denied', 'Otro administrador debe modificar tu cuenta.');
    }
    if (
      typeof action === 'string' &&
      ['reset', 'repair_reset', 'update', 'enable', 'delete', 'approve_setup'].includes(action)
    )
      return manageAccountProfile({ auth, firestore, now }, data || {}, context);
    if (action === 'invite') return issueInvitation(uid, context);
    if (action === 'recover') {
      if (typeof uid !== 'string' || !/^hhrn_[a-f0-9-]{36}$/.test(uid)) throw genericFailure();
      await repairCredentialOperation({ auth, firestore, now }, uid);
      return issueInvitation(uid, context);
    }
    if (
      typeof action !== 'string' ||
      !['suspend', 'retire', 'revoke'].includes(action) ||
      typeof uid !== 'string' ||
      !/^hhrn_[a-f0-9-]{36}$/.test(uid)
    )
      throw genericFailure();
    const ref = firestore.collection(ACCESS).doc(uid);
    const operationId = randomUUID();
    const transition = await firestore.runTransaction(async tx => {
      const account = /** @type {import('./accountPolicy').AccountAccessDoc | undefined} */ (
        (await tx.get(ref)).data()
      );
      if (
        !account ||
        account.status === 'retired' ||
        (action === 'revoke' && account.credentialOperation)
      )
        throw genericFailure();
      tx.update(ref, {
        status:
          action === 'retire' ? 'retired' : action === 'suspend' ? 'suspended' : account.status,
        version: account.version + 1,
        ...(action === 'suspend' && account.status !== 'suspended'
          ? { suspendedFrom: account.status }
          : {}),
        ...CLEAR_INITIAL_PASSWORD_STATE,
        updatedAt: now(),
        operationId,
        ...(!account.credentialOperation ? credentialLock(operationId, now()) : {}),
      });
      audit(firestore, tx, adminAuth.uid, uid, action, now());
      return {
        ownsLock: !account.credentialOperation,
        version: account.version + 1,
        status: account.status,
        role: account.role,
      };
    });
    // An existing credential operation owns all provider writes. Version/state fences
    // revoke immediately; that worker observes the interruption before releasing its lock.
    if (!transition.ownsLock) return { success: true };
    await auth.revokeRefreshTokens(uid);
    if (action === 'revoke' && transition.status === 'active') {
      await auth.setCustomUserClaims(uid, {
        hhrAccountVersion: transition.version,
        role: transition.role,
      });
    }
    if (action !== 'revoke') await auth.updateUser(uid, { disabled: true });
    await completeCredentialOperation(firestore, uid, operationId);
    return { success: true };
  };

  /**
   * @param {unknown} _data
   * @param {import('./accountPolicy').AccountCallableContext} context
   */
  const enableIndividualOnly = async (_data, context) => {
    const adminAuth = await assertAdmin(context);
    /** @type {Record<string, string>} */
    const protectedGoogle = {};
    /** @type {Record<string, string | undefined>} */
    const protectedRoles = {};
    for (const email of Object.keys(PROTECTED)) {
      const user = await auth.getUserByEmail(email);
      if (
        user.disabled ||
        !user.emailVerified ||
        !user.providerData.some(provider => provider.providerId === 'google.com')
      ) {
        throw new HttpsError(
          'failed-precondition',
          'Verifica ambos accesos Google antes de retirar los accesos antiguos.'
        );
      }
      protectedGoogle[email] = user.uid;
      protectedRoles[user.uid] = PROTECTED[email];
    }
    // Keep a verified administrator at cutover; neither UI nor account endpoints can remove it.
    if (
      !isAdminRole(protectedRoles[adminAuth.uid]) ||
      adminAuth.token.email_verified !== true ||
      adminAuth.token.firebase?.sign_in_provider !== 'google.com'
    )
      throw genericFailure();
    await firestore.runTransaction(async tx => {
      // Preserve device policy and grants during the individual account cutover.
      tx.set(
        firestore.doc(POLICY),
        {
          enabled: true,
          protectedGoogle,
          protectedRoles,
          enabledAt: now(),
          enabledBy: adminAuth.uid,
        },
        { mergeFields: ['enabled', 'protectedGoogle', 'protectedRoles', 'enabledAt', 'enabledBy'] }
      );
      audit(firestore, tx, adminAuth.uid, adminAuth.uid, 'individual_access_enabled', now());
    });
    return { success: true };
  };
  return { createAccount, listAccounts, manageAccount, enableIndividualOnly };
};

module.exports = { createAccountAdministration };
