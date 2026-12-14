const { timingSafeEqual } = require('node:crypto');
const {
  ACCESS,
  INVITES,
  CLEAR_INITIAL_PASSWORD_STATE,
  digest,
  hashInitialPassword,
  newSecret,
  normalizeInitialPassword,
  randomUUID,
  genericFailure,
} = require('./accountPolicy');

// Older pending accounts have no expiring code. Never expose the hash to the panel.
/** @param {import('./accountPolicy').AccountAccessDoc | undefined} account */
const initialPasswordExpiry = account =>
  account?.status === 'pending' &&
  account.initialPasswordEnabled === true &&
  typeof account.initialPasswordHash === 'string' &&
  account.initialPasswordHash.length === 64 &&
  typeof account.initialPasswordExpiresAt === 'number' &&
  Number.isFinite(account.initialPasswordExpiresAt)
    ? account.initialPasswordExpiresAt
    : null;

// The one-time initial password never creates an Auth session or grants clinical access.
/**
 * @param {{
 *   firestore: import('./accountPolicy').AccountFirestore;
 *   uid: string | undefined;
 *   password: unknown;
 *   now: () => number;
 * }} params
 * @returns {Promise<{ requiresSetup: true; activationToken: string } | null>}
 */
const beginInitialPassword = async ({ firestore, uid, password, now }) => {
  if (!uid) return null;
  const normalizedCode = normalizeInitialPassword(password);
  if (!normalizedCode) return null;
  const ref = firestore.collection(ACCESS).doc(uid);
  const account = /** @type {import('./accountPolicy').AccountAccessDoc | undefined} */ (
    (await ref.get()).data()
  );
  const at = now();
  const expiresAt = initialPasswordExpiry(account);
  if (!account || !account.initialPasswordHash || expiresAt === null) return null;
  if (expiresAt <= at) throw genericFailure();
  const candidateHash = hashInitialPassword(uid, account.version, normalizedCode);
  if (!timingSafeEqual(Buffer.from(candidateHash), Buffer.from(account.initialPasswordHash))) {
    throw genericFailure();
  }
  const id = randomUUID();
  const secret = newSecret();
  await firestore.runTransaction(async tx => {
    const current = /** @type {import('./accountPolicy').AccountAccessDoc | undefined} */ (
      (await tx.get(ref)).data()
    );
    const txNow = now();
    if (
      current?.status !== 'pending' ||
      !current.initialPasswordEnabled ||
      current.credentialOperation ||
      current.version !== account.version ||
      current.initialPasswordHash !== account.initialPasswordHash ||
      typeof current.initialPasswordExpiresAt !== 'number' ||
      !Number.isFinite(current.initialPasswordExpiresAt) ||
      current.initialPasswordExpiresAt <= txNow
    ) {
      throw genericFailure();
    }
    tx.update(ref, {
      ...CLEAR_INITIAL_PASSWORD_STATE,
      updatedAt: txNow,
    });
    tx.create(firestore.collection(INVITES).doc(id), {
      uid,
      version: current.version,
      status: 'issued',
      secretHash: digest(secret),
      expiresAt: txNow + 10 * 60000,
    });
  });
  return { requiresSetup: true, activationToken: `${id}.${secret}` };
};
module.exports = { beginInitialPassword, initialPasswordExpiry };
