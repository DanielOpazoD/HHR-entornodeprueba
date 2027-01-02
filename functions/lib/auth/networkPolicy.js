const { createHmac, timingSafeEqual } = require('node:crypto');
const { GENERAL_LOGIN_ROLES } = require('./authConfig');
const { isAdminRole } = require('./rolePredicates');

const POLICY = 'config/individualAccounts';

// One active login per UID. The grant is checked on each request, including
// requests with a still-valid Firebase token after a device is revoked.
/**
 * @param {Record<string, any>} policy
 * @param {import('firebase-admin/auth').DecodedIdToken} token
 * @param {number} now
 */
function hasDeviceSession(policy, token, now) {
  const grant = policy.deviceSessions?.[token.uid];
  return (
    policy.deviceMode === 'enforce' &&
    Number.isSafeInteger(token.auth_time) &&
    token.auth_time > 0 &&
    grant?.authTime === token.auth_time &&
    Number.isSafeInteger(grant.expiresAt) &&
    grant.expiresAt > now
  );
}

const switches = ['site', 'device', 'functions', 'firestore', 'storage'];
const denied = () => {
  throw new Error('Operación de seguridad denegada');
};

/** @param {Record<string, any>} policy */
function readPolicy(policy) {
  const controls = policy.networkControls === undefined ? {} : policy.networkControls;
  if (!controls || typeof controls !== 'object' || Array.isArray(controls)) denied();
  for (const key of ['site', 'functions', 'firestore', 'storage']) {
    if (controls[key] !== undefined && typeof controls[key] !== 'boolean') denied();
  }
  const flags = {
    site: controls.site ?? false,
    device: policy.deviceMode === 'enforce',
    functions: controls.functions ?? false,
    firestore: controls.firestore ?? false,
    storage: controls.storage ?? false,
  };
  const revision = controls.revision === undefined ? 0 : controls.revision;
  if (
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    ![undefined, 'enforce', 'off'].includes(policy.deviceMode)
  )
    denied();
  return { flags, revision };
}

/**
 * @param {{firestore: import('firebase-admin/firestore').Firestore, resolveRole: ResolveRoleForEmailFn, gatewayReady?: boolean}} services
 * @param {import('firebase-admin/auth').DecodedIdToken} token
 * @param {string} ip
 * @param {{action: string, control: keyof ReturnType<typeof readPolicy>['flags'], enabled: boolean, revision: number}} payload
 */
async function administer(services, token, ip, payload) {
  const { uid, auth_time: login } = token;
  if (
    !/^[A-Za-z0-9_-]{1,128}$/.test(uid) ||
    !Number.isSafeInteger(login) ||
    login <= 0 ||
    Date.now() - login * 1000 > 12 * 3600000
  )
    denied();
  const role = await services.resolveRole(
    token.email,
    { auth: { uid, token } },
    { bypassRolesCache: true }
  );
  if (!isAdminRole(role)) denied();
  const db = services.firestore;
  const ref = db.doc(POLICY);
  return db.runTransaction(
    async (/** @type {import('firebase-admin/firestore').Transaction} */ tx) => {
      const policy = (await tx.get(ref)).data() ?? {};
      const current = readPolicy(policy);
      if (
        current.flags.device &&
        (!hasDeviceSession(policy, token, Date.now()) || policy.deviceSessions[uid].ip !== ip)
      )
        denied();
      if (payload.action === 'settings') return current;
      if (
        payload.action !== 'update' ||
        !switches.includes(payload.control) ||
        typeof payload.enabled !== 'boolean' ||
        payload.revision !== current.revision
      )
        denied();
      const { control, enabled } = payload;
      if (current.flags[control] === enabled) return current;
      if (
        enabled &&
        control === 'device' &&
        (!hasDeviceSession({ ...policy, deviceMode: 'enforce' }, token, Date.now()) ||
          policy.deviceSessions[uid].ip !== ip)
      )
        denied();
      if (enabled && !services.gatewayReady) denied();
      const flags = { ...current.flags, [control]: enabled };
      const revision = current.revision + 1;
      const changes = {
        networkControls: {
          site: flags.site,
          firestore: flags.firestore,
          storage: flags.storage,
          functions: flags.functions,
          revision,
        },
        deviceMode: flags.device ? 'enforce' : 'off',
      };
      tx.set(ref, changes, { mergeFields: ['networkControls', 'deviceMode'] });
      tx.create(db.collection('hhr_security_audit').doc(), {
        actor: uid,
        at: Date.now(),
        control,
        enabled,
        revision,
      });
      return { flags, revision };
    }
  );
}

/**
 * @param {{auth: import('firebase-admin/auth').Auth, resolveRole: ResolveRoleForEmailFn}} services
 * @param {import('firebase-admin/auth').DecodedIdToken} token
 * @param {string} ip
 * @param {Record<string, any>} policy
 */
async function gatewayCredential(services, token, ip, policy) {
  const { uid, auth_time: login, firebase, hhrAccountVersion } = token;
  if (
    !['password', 'google.com'].includes(firebase?.sign_in_provider) ||
    token.hhrGateway !== undefined ||
    !Number.isSafeInteger(login) ||
    login <= 0
  )
    denied();
  const role = await services.resolveRole(
    token.email,
    { auth: { uid, token } },
    { bypassRolesCache: true }
  );
  if (!role || !GENERAL_LOGIN_ROLES.has(role)) denied();
  if (
    policy.deviceMode === 'enforce' &&
    (!hasDeviceSession(policy, token, Date.now()) || policy.deviceSessions[uid].ip !== ip)
  )
    denied();
  // Token stays on the server. Only the validated provider and original sign-in
  // time are delegated, never arbitrary browser claims or elevated roles.
  const custom = await services.auth.createCustomToken(uid, {
    hhrGateway: true,
    hhrGatewayLogin: login,
    hhrGatewayProvider: firebase.sign_in_provider,
    ...(Number.isSafeInteger(hhrAccountVersion) ? { hhrAccountVersion } : {}),
  });
  const apiKey = process.env.HHR_GATEWAY_FIREBASE_API_KEY;
  if (!apiKey || !/^[a-zA-Z0-9_-]+$/.test(apiKey)) return denied();
  const response = await fetch(
    'https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=' + apiKey,
    {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: custom, returnSecureToken: true }),
      signal: AbortSignal.timeout(8000),
    }
  );
  if (!response.ok) denied();
  const { idToken } = await response.json();
  const verified = await services.auth.verifyIdToken(idToken);
  if (
    verified.uid !== uid ||
    verified.hhrGateway !== true ||
    verified.hhrGatewayLogin !== login ||
    verified.hhrGatewayProvider !== firebase.sign_in_provider ||
    verified.firebase?.sign_in_provider !== 'custom' ||
    verified.email !== token.email ||
    verified.email_verified !== token.email_verified
  )
    denied();
  return { idToken };
}

/** @param {any} request @param {string} name @param {string} secret */
function checkFunctionProof(request, name, secret) {
  const signature = request.headers['x-hhr-gateway'];
  const received = request.headers['x-hhr-timestamp'];
  const ip = request.headers['x-hhr-ip'];
  if (
    !secret ||
    secret.length < 32 ||
    !/^[a-f0-9]{64}$/.test(signature) ||
    !ip ||
    !/^\d{13}$/.test(received) ||
    Math.abs(Date.now() - Number(received)) > 30000
  )
    return false;
  const message = JSON.stringify([
    name,
    request.method,
    received,
    ip,
    request.headers.authorization ?? '',
    request.rawBody?.toString('base64') ?? '',
  ]);
  const expected = createHmac('sha256', secret).update(message).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}

module.exports = {
  POLICY,
  hasDeviceSession,
  readPolicy,
  administer,
  gatewayCredential,
  checkFunctionProof,
};
