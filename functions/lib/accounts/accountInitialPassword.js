const { HttpsError } = require('firebase-functions/v2/https');
const {
  ACCESS,
  INVITES,
  CLEAR_INITIAL_PASSWORD_STATE,
  digest,
  newSecret,
  randomUUID,
  genericFailure,
  audit,
} = require('./accountPolicy');

// The RUT is public. Only a recently authenticated admin can turn a request into an
// issued invitation. The browser keeps the secret, the panel sees only the request ID.
/**
 * @param {{
 *   firestore: import('./accountPolicy').AccountFirestore;
 *   uid: string | undefined;
 *   rut: string;
 *   password: unknown;
 *   now: () => number;
 * }} params
 */
const beginInitialPassword = async ({ firestore, uid, rut, password, now }) => {
  if (!uid || password !== rut.split('-')[0]) return null;
  const ref = firestore.collection(ACCESS).doc(uid);
  const id = randomUUID();
  const secret = newSecret();
  await firestore.runTransaction(async tx => {
    const current = /** @type {import('./accountPolicy').AccountAccessDoc | undefined} */ (
      (await tx.get(ref)).data()
    );
    const at = now();
    if (
      current?.status !== 'pending' ||
      current.credentialOperation ||
      (current.setupRequest?.approved && current.setupRequest.expiresAt > at)
    ) {
      throw genericFailure();
    }
    const expiresAt = at + 10 * 60000;
    tx.update(ref, {
      ...CLEAR_INITIAL_PASSWORD_STATE,
      setupRequest: { id, expiresAt, approved: false },
    });
    tx.create(firestore.collection(INVITES).doc(id), {
      uid,
      version: current.version,
      status: 'requested',
      secretHash: digest(secret),
      expiresAt,
    });
  });
  return { requiresSetup: /** @type {const} */ (true), activationToken: `${id}.${secret}` };
};

/**
 * @param {import('./accountPolicy').AccountFirestore} firestore
 * @param {string} actorUid
 * @param {unknown} uid
 * @param {unknown} requestId
 * @param {() => number} now
 */
const approveSetup = async (firestore, actorUid, uid, requestId, now) => {
  if (
    typeof uid !== 'string' ||
    !/^hhrn_[a-f0-9-]{36}$/.test(uid) ||
    typeof requestId !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(requestId)
  )
    throw genericFailure();
  const ref = firestore.collection(ACCESS).doc(uid);
  const invite = firestore.collection(INVITES).doc(requestId);
  await firestore.runTransaction(async tx => {
    const account = /** @type {import('./accountPolicy').AccountAccessDoc | undefined} */ (
      (await tx.get(ref)).data()
    );
    const request = /** @type {import('./accountPolicy').AccountInvitationDoc | undefined} */ (
      (await tx.get(invite)).data()
    );
    const at = now();
    if (
      account?.status !== 'pending' ||
      account.credentialOperation ||
      account.setupRequest?.id !== requestId ||
      request?.status !== 'requested' ||
      request.uid !== uid ||
      request.version !== account.version ||
      !Number.isFinite(request.expiresAt) ||
      request.expiresAt <= at
    )
      throw new HttpsError('failed-precondition', 'La solicitud cambió o venció.', {
        reason: 'setup-stale',
      });
    tx.update(invite, { status: 'issued' });
    tx.update(ref, { setupRequest: { ...account.setupRequest, approved: true } });
    audit(firestore, tx, actorUid, uid, 'approve_setup', at);
  });
  return { success: true };
};

module.exports = { beginInitialPassword, approveSetup };
