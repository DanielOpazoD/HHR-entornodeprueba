const { HttpsError } = require('firebase-functions/v2/https');
const { digest, genericFailure } = require('./accountPolicy');
const { extractTrustedClientIp } = require('../http/trustedClientIp');

/**
 * @typedef {{ count: number; until: number; expireAt?: Date }} RateLimitCounterDoc
 * @typedef {{ attempts?: number, beforeReadMs?: number, readMs?: number, afterReadMs?: number }} RateLimitTimings
 * @typedef {{ passwordRequestMs: number; revocationCheckMs: number }} VerifyPasswordTimings
 * @typedef {{
 *   uid: string;
 *   token: import('firebase-admin/auth').DecodedIdToken;
 *   timings: VerifyPasswordTimings;
 * }} VerifiedPasswordSession
 * @typedef {{
 *   auth: import('./accountPolicy').AccountAuth;
 *   email: string;
 *   password: unknown;
 *   apiKey: unknown;
 *   returnVerifiedSession?: boolean;
 * }} VerifyPasswordParams
 * @typedef {{
 *   (params: VerifyPasswordParams & { returnVerifiedSession: true }): Promise<VerifiedPasswordSession>;
 *   (params: VerifyPasswordParams & { returnVerifiedSession?: false }): Promise<string>;
 * }} PasswordVerifierFn
 */

const RATE_LIMIT_TTL_GRACE_MS = 60 * 60 * 1000;

/**
 * @param {RateLimitCounterDoc | undefined} data
 * @param {number} limit
 * @param {number} now
 * @returns {RateLimitCounterDoc | null}
 */
const nextLimitCounter = (data, limit, now) => {
  const fresh = Boolean(data && data.until > now);
  const count = fresh && data ? data.count : 0;
  if (count >= limit) return null;
  const until = fresh && data ? data.until : now + 5 * 60000;
  return { count: count + 1, until, expireAt: new Date(until + RATE_LIMIT_TTL_GRACE_MS) };
};

const limitFailure = () =>
  new HttpsError('resource-exhausted', 'Espera unos minutos antes de volver a intentar.');

/**
 * @param {import('./accountPolicy').AccountFirestore} firestore
 * @param {import('./accountPolicy').AccountCallableContext | null | undefined} context
 * @param {string} key
 * @param {import('firebase-admin/firestore').DocumentReference} [readRef]
 * @param {RateLimitTimings} [timings]
 * @returns {Promise<import('firebase-admin/firestore').DocumentSnapshot | undefined>}
 */
const rateLimit = async (firestore, context, key, readRef, timings) => {
  // Prefer platform-appended rightmost proxy hop; never trust leftmost caller headers.
  const ip = extractTrustedClientIp(context?.rawRequest) || 'unknown';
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
    const nextIp = nextLimitCounter(
      /** @type {RateLimitCounterDoc | undefined} */ (ipSnapshot?.data()),
      100,
      now
    );
    if (!nextIp) return { allowed: false };
    tx.set(ipRef, nextIp);
    const nextAccount = nextLimitCounter(
      /** @type {RateLimitCounterDoc | undefined} */ (accountSnapshot?.data()),
      10,
      now
    );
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

/**
 * @overload
 * @param {VerifyPasswordParams & { returnVerifiedSession: true }} params
 * @returns {Promise<VerifiedPasswordSession>}
 */
/**
 * @overload
 * @param {VerifyPasswordParams & { returnVerifiedSession?: false }} params
 * @returns {Promise<string>}
 */
/**
 * @param {VerifyPasswordParams} params
 * @returns {Promise<string | VerifiedPasswordSession>}
 */
async function verifyPassword({ auth, email, password, apiKey, returnVerifiedSession = false }) {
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
  try {
    const requestStartedAt = performance.now();
    // Firebase Admin uses Node's HTTP(S) agent for the revocation lookup on this same host.
    const { request } = emulator ? require('node:http') : require('node:https');
    const url = `${base}/accounts:signInWithPassword?key=${encodeURIComponent(apiKey)}`;
    const response = await new Promise((resolve, reject) => {
      const req = request(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(15000),
        },
        resolve
      );
      req.on('error', reject);
      req.end(JSON.stringify({ email, password, returnSecureToken: true }));
    });
    if (response.statusCode !== 200) {
      response.resume();
      throw genericFailure();
    }
    const result = /** @type {{ idToken?: unknown }} */ (
      await require('node:stream/consumers').json(response)
    );
    if (typeof result?.idToken !== 'string' || !result.idToken) throw genericFailure();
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
    // Do not propagate SDK or transport errors: they can contain credentials or tokens.
    throw genericFailure();
  }
}

module.exports = { rateLimit, verifyPassword };
