const { HttpsError } = require('firebase-functions/v2/https');
const { digest, genericFailure } = require('./accountPolicy');

const nextLimitCounter = (data, limit, now) => {
  const fresh = data && data.until > now;
  const count = fresh ? data.count : 0;
  return count >= limit ? null : { count: count + 1, until: fresh ? data.until : now + 5 * 60000 };
};

const limitFailure = () =>
  new HttpsError('resource-exhausted', 'Espera unos minutos antes de volver a intentar.');

/**
 * @typedef {{ attempts?: number, beforeReadMs?: number, readMs?: number, afterReadMs?: number }} RateLimitTimings
 */

/**
 * @param {import('firebase-admin/firestore').DocumentReference} [readRef]
 * @param {RateLimitTimings} [timings]
 */
const rateLimit = async (firestore, context, key, readRef, timings) => {
  // Express supplies the platform-normalized address; never trust a body/header address.
  const ip = context?.rawRequest?.ip || context?.rawRequest?.socket?.remoteAddress || 'unknown';
  const limits = firestore.collection('hhr_account_rate_limits');
  const ipRef = limits.doc(digest(`ip:${ip}`));
  const accountRef = limits.doc(digest(`account:${key}`));
  const now = Date.now();
  const startedAt = performance.now();
  let attempts = 0;
  let firstReadAt = startedAt;
  let lastReadEndedAt = startedAt;
  let readMs = 0;
  const result = await firestore.runTransaction(async tx => {
    const readStartedAt = performance.now();
    if (attempts === 0) firstReadAt = readStartedAt;
    attempts += 1;
    let snapshots;
    try {
      snapshots = await tx.getAll(ipRef, accountRef, ...(readRef ? [readRef] : []));
    } finally {
      lastReadEndedAt = performance.now();
      readMs += lastReadEndedAt - readStartedAt;
    }
    const [ipSnapshot, accountSnapshot, readSnapshot] = snapshots;
    const nextIp = nextLimitCounter(ipSnapshot.data(), 100, now);
    if (!nextIp) return { allowed: false };
    tx.set(ipRef, nextIp);
    const nextAccount = nextLimitCounter(accountSnapshot.data(), 10, now);
    // Account rejection still consumes the IP attempt; commit before throwing.
    if (!nextAccount) return { allowed: false };
    tx.set(accountRef, nextAccount);
    return { allowed: true, readSnapshot };
  });
  if (!result.allowed) throw limitFailure();
  if (timings) {
    timings.attempts = attempts;
    timings.beforeReadMs = Math.round(firstReadAt - startedAt);
    timings.readMs = Math.round(readMs);
    timings.afterReadMs = Math.round(performance.now() - lastReadEndedAt);
  }
  // A retried transaction must expose only the snapshot whose writes committed.
  return result.readSnapshot;
};

const verifyPassword = async ({
  auth,
  email,
  password,
  apiKey,
  fetchImpl = fetch,
  returnVerifiedSession = false,
}) => {
  if (
    typeof password !== 'string' ||
    password.length > 128 ||
    typeof apiKey !== 'string' ||
    !/^[A-Za-z0-9_-]{10,100}$/.test(apiKey)
  )
    throw genericFailure();
  const emulator = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  if (emulator && !/^(127\.0\.0\.1|localhost):\d+$/.test(emulator)) throw genericFailure();
  const base = emulator
    ? `http://${emulator}/identitytoolkit.googleapis.com/v1`
    : 'https://identitytoolkit.googleapis.com/v1';
  let response;
  try {
    const requestStartedAt = performance.now();
    response = await fetchImpl(
      `${base}/accounts:signInWithPassword?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, returnSecureToken: true }),
        signal: AbortSignal.timeout(15000),
      }
    );
    if (!response.ok) throw genericFailure();
    const result = await response.json();
    const tokenReceivedAt = performance.now();
    // A client API key is public, but never an authority for project/UID selection.
    const verified = await auth.verifyIdToken(result.idToken, true);
    if (verified.email !== email) throw genericFailure();
    if (!returnVerifiedSession) return verified.uid;
    return {
      uid: verified.uid,
      token: verified,
      timings: {
        passwordRequestMs: Math.round(tokenReceivedAt - requestStartedAt),
        revocationCheckMs: Math.round(performance.now() - tokenReceivedAt),
      },
    };
  } catch {
    // Do not propagate SDK/fetch errors: they can contain credentials or tokens.
    throw genericFailure();
  }
};

module.exports = { rateLimit, verifyPassword };
