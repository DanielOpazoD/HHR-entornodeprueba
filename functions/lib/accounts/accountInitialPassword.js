const {
  ACCESS,
  INVITES,
  digest,
  newSecret,
  randomUUID,
  genericFailure,
} = require('./accountPolicy');

// The browser keeps this one-use handoff in memory. It cannot start a session.
// Reset, suspension and profile changes invalidate it through the account version.
/**
 * @param {{
 *   firestore: import('./accountPolicy').AccountFirestore;
 *   uid: string | undefined;
 *   rut: string;
 *   password: unknown;
 * }} params
 */
const beginInitialPassword = async ({ firestore, uid, rut, password }) => {
  if (!uid || password !== rut.split('-')[0]) return null;
  const ref = firestore.collection(ACCESS).doc(uid);
  const id = randomUUID();
  const secret = newSecret();
  await firestore.runTransaction(async tx => {
    const current = /** @type {import('./accountPolicy').AccountAccessDoc | undefined} */ (
      (await tx.get(ref)).data()
    );
    if (current?.status !== 'pending' || current.credentialOperation) throw genericFailure();
    tx.create(firestore.collection(INVITES).doc(id), {
      uid,
      version: current.version,
      status: 'registration',
      secretHash: digest(secret),
    });
  });
  return { requiresSetup: /** @type {const} */ (true), activationToken: `${id}.${secret}` };
};

module.exports = { beginInitialPassword };
