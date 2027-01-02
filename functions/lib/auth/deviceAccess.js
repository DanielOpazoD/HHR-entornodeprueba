const {
  createHash,
  createHmac,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify,
} = require('node:crypto');
const { POLICY } = require('./deviceSession');
const { GENERAL_LOGIN_ROLES } = require('./authConfig');
const { readPolicy, administer, gatewayCredential } = require('./networkPolicy');

const hash = (/** @type {string | Buffer} */ value) => createHash('sha256').update(value).digest();
const reject = () => {
  throw new Error('Acceso denegado');
};

/** @param {Buffer} raw @param {string} signature @param {string} secret @param {number} now */
function readEnvelope(raw, signature, secret, now) {
  if (!secret || secret.length < 32 || !/^[a-f0-9]{64}$/.test(signature) || raw.length > 32768)
    reject();
  const expected = createHmac('sha256', secret).update(raw).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) reject();
  const envelope = JSON.parse(raw.toString('utf8'));
  if (!Number.isSafeInteger(envelope.timestamp) || Math.abs(now - envelope.timestamp) > 30000)
    reject();
  return envelope;
}

/** @param {string} value */
function decode(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) return reject();
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.toString('base64url') !== value) return reject();
  return bytes;
}

/** @param {string} value */
function publicKey(value) {
  const key = createPublicKey({ key: decode(value), format: 'der', type: 'spki' });
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
    reject();
  return key;
}

// Only operator-approved ES256 public keys are accepted. No attestation or
// untrusted COSE keys are parsed here. The browser exports the SPKI at enrollment.
/** @param {any} assertion @param {any} key @param {string} challenge @param {string} origin */
function verifyAssertion(assertion, key, challenge, origin) {
  const data = decode(assertion.clientDataJSON);
  const client = JSON.parse(data.toString('utf8'));
  if (
    client.type !== 'webauthn.get' ||
    client.challenge !== challenge ||
    client.origin !== origin ||
    client.crossOrigin === true ||
    assertion.id !== key.id
  )
    reject();
  const authData = decode(assertion.authenticatorData);
  const rp = hash(new URL(origin).hostname);
  // Require UP and UV. Reject backup eligibility/state, attested data and extensions.
  if (authData.length !== 37 || !authData.subarray(0, 32).equals(rp) || authData[32] !== 5)
    reject();
  const signed = Buffer.concat([authData, hash(data)]);
  if (!verify('sha256', signed, publicKey(key.spki), decode(assertion.signature))) reject();
  const counter = authData.readUInt32BE(33);
  if ((counter || key.counter) && counter <= key.counter) reject();
  return counter;
}

/**
 * @param {{auth: import('firebase-admin/auth').Auth, firestore: import('firebase-admin/firestore').Firestore, resolveRole: ResolveRoleForEmailFn, gatewayReady?: boolean}} services
 * @param {any} envelope
 * @param {string} origin
 */
async function authorizeDevice(services, envelope, origin) {
  const { ip, authorization, payload } = envelope;
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.origin !== origin || !ip) reject();
  const bearer = /^Bearer (\S+)$/.exec(authorization);
  if (!bearer?.[1]) return reject();
  const token = await services.auth.verifyIdToken(bearer[1], true);
  const { uid, auth_time: authTime } = token;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid) || !Number.isSafeInteger(authTime) || authTime <= 0)
    reject();
  if (payload.action === 'settings' || payload.action === 'update') {
    return administer(services, token, ip, payload);
  }
  const role = await services.resolveRole(
    token.email ?? '',
    { auth: { uid, token } },
    { bypassRolesCache: true }
  );
  if (!role || !GENERAL_LOGIN_ROLES.has(role)) reject();

  const db = services.firestore;
  const registry = db.doc('hhr_device_registry/' + uid);
  const policy = db.doc(POLICY);
  return db.runTransaction(
    async (/** @type {import('firebase-admin/firestore').Transaction} */ tx) => {
      const now = Date.now();
      const record = (await tx.get(registry)).data();
      if (
        !record ||
        record.enabled !== true ||
        !Number.isSafeInteger(record.expiresAt) ||
        record.expiresAt <= now ||
        !Array.isArray(record.ips) ||
        !record.ips.includes(ip)
      )
        return reject();
      const registered = record.keys ?? [];
      if (!Array.isArray(registered) || registered.length > 10) return reject();
      const keys = registered.filter(
        key =>
          Array.isArray(key.ips) &&
          key.ips.includes(ip) &&
          Number.isSafeInteger(key.expiresAt) &&
          key.expiresAt > now &&
          Number.isSafeInteger(key.counter) &&
          key.counter >= 0 &&
          typeof key.id === 'string' &&
          typeof key.spki === 'string' &&
          key.fingerprint === hash(decode(key.spki)).toString('hex')
      );
      const rpId = url.hostname;
      if (payload.action === 'start') {
        const register =
          Number.isSafeInteger(record.enrollmentExpiresAt) &&
          record.enrollmentExpiresAt > now &&
          !record.pending;
        if (!register && !keys.length) return reject();
        const challenge = randomBytes(32).toString('base64url');
        tx.update(registry, {
          challenge: { value: challenge, authTime, ip, expiresAt: now + 120000, register },
        });
        const options = { challenge, timeout: 90000 };
        if (register) {
          return {
            register,
            options: {
              ...options,
              rp: { name: 'HHR Pruebas', id: rpId },
              user: {
                id: hash(uid).toString('base64url'),
                name: 'HHR',
                displayName: 'HHR Pruebas',
              },
              pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
              authenticatorSelection: { userVerification: 'required', residentKey: 'discouraged' },
              excludeCredentials: registered.map(key => ({ type: 'public-key', id: key.id })),
              attestation: 'none',
            },
          };
        }
        return {
          register,
          options: {
            ...options,
            rpId,
            userVerification: 'required',
            allowCredentials: keys.map(key => ({ type: 'public-key', id: key.id })),
          },
        };
      }
      const challenge = record.challenge;
      if (
        !challenge ||
        !Number.isSafeInteger(challenge.expiresAt) ||
        challenge.expiresAt <= now ||
        challenge.authTime !== authTime ||
        challenge.ip !== ip
      )
        return reject();
      if (payload.action === 'register' && challenge.register) {
        if (
          record.pending ||
          !Number.isSafeInteger(record.enrollmentExpiresAt) ||
          record.enrollmentExpiresAt <= now ||
          registered.length >= 10 ||
          payload.challenge !== challenge.value
        )
          return reject();
        const { id, spki } = payload;
        if (decode(id).length > 1024 || registered.some(key => key.id === id)) return reject();
        publicKey(spki);
        const fingerprint = hash(decode(spki)).toString('hex');
        tx.update(registry, {
          pending: { id, spki, counter: 0, fingerprint },
          challenge: null,
          enrollmentExpiresAt: 0,
        });
        return { fingerprint };
      }
      if (payload.action !== 'verify' || challenge.register) return reject();
      const key = keys.find(item => item.id === payload.id);
      if (!key) return reject();
      const counter = verifyAssertion(payload, key, challenge.value, origin);
      const expiresAt = Math.min(now + 30 * 60000, record.expiresAt, key.expiresAt);
      tx.update(registry, {
        challenge: null,
        keys: registered.map(item => (item === key ? { ...key, counter } : item)),
      });
      tx.set(
        policy,
        { deviceSessions: { [uid]: { authTime, expiresAt, device: key.fingerprint, ip } } },
        { mergeFields: ['deviceSessions.' + uid] }
      );
      return { expiresAt };
    }
  );
}

/** @param {Parameters<typeof authorizeDevice>[0]} services */
function createDeviceAccess(services) {
  const { onRequest } = require('firebase-functions/v2/https');
  return onRequest(
    {
      region: 'southamerica-west1',
      // A fresh installation can deploy without provisioning the optional bridge.
      ...(process.env.HHR_DEVICE_ORIGIN ? { secrets: ['HHR_DEVICE_BRIDGE_SECRET'] } : {}),
      maxInstances: 5,
      timeoutSeconds: 20,
    },
    async (request, response) => {
      response.setHeader('Cache-Control', 'private, no-store');
      try {
        if (request.method !== 'POST' || !process.env.HHR_DEVICE_ORIGIN) return reject();
        const envelope = readEnvelope(
          request.rawBody,
          request.get('X-HHR-Signature') ?? '',
          process.env.HHR_DEVICE_BRIDGE_SECRET ?? '',
          Date.now()
        );
        let result;
        if (envelope.scope === 'gateway') {
          const policy = (await services.firestore.doc(POLICY).get()).data() ?? {};
          const { flags } = readPolicy(policy);
          if (envelope.payload.action === 'status') {
            result = flags;
          } else {
            const { service } = envelope.payload;
            if (service !== 'firestore' && service !== 'storage') return reject();
            if (service === 'firestore' ? !flags.firestore : !flags.storage) return reject();
            const bearer = /^Bearer (\S+)$/.exec(envelope.authorization ?? '');
            if (!bearer?.[1]) return reject();
            const token = await services.auth.verifyIdToken(bearer[1], true);
            result = await gatewayCredential(services, token, envelope.ip, policy);
          }
        } else {
          result = await authorizeDevice(
            {
              ...services,
              gatewayReady:
                process.env.HHR_GATEWAY_READY === 'true' &&
                envelope.managed === true &&
                Boolean(process.env.HHR_GATEWAY_FIREBASE_API_KEY),
            },
            envelope,
            process.env.HHR_DEVICE_ORIGIN ?? ''
          );
        }
        response.json(result);
      } catch {
        response.status(403).json({ error: 'Acceso denegado' });
      }
    }
  );
}

module.exports = { authorizeDevice, createDeviceAccess, readEnvelope, verifyAssertion };
