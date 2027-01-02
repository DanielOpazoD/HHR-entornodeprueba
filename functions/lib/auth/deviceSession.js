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

// These endpoints issue or recover credentials, or return public login settings.
// Authentication alone never creates a grant.
const bootstrap = new Set([
  'deviceAccessSantiago',
  'signInWithRutSantiago',
  'activateNursingAccountSantiago',
  'requestNursingPasswordRecoverySantiago',
  'resetNursingPasswordSantiago',
  'eloisaExtensionPolicySantiago',
]);

/**
 * @param {string} name
 * @param {any} handler
 * @param {{auth: import('firebase-admin/auth').Auth, firestore: import('firebase-admin/firestore').Firestore}} services
 */
function guardEndpoint(name, handler, services) {
  const endpoint = handler.__endpoint;
  if (name === 'deviceAccessSantiago' || !(endpoint?.httpsTrigger || endpoint?.callableTrigger)) {
    return handler;
  }
  const secrets = endpoint.secretEnvironmentVariables ?? [];
  if (
    !secrets.some((/** @type {{key: string}} */ item) => item.key === 'HHR_DEVICE_BRIDGE_SECRET')
  ) {
    endpoint.secretEnvironmentVariables = [...secrets, { key: 'HHR_DEVICE_BRIDGE_SECRET' }];
  }

  // Preserve Firebase discovery, trigger settings and the callable test interface.
  return new Proxy(handler, {
    async apply(target, receiver, args) {
      const [request, response] = args;
      if (request.method === 'OPTIONS') return Reflect.apply(target, receiver, args);
      let allowed = false;
      try {
        const policy = (await services.firestore.doc(POLICY).get()).data() ?? {};
        const { checkFunctionProof, readPolicy } = require('./networkPolicy');
        const { flags } = readPolicy(policy);
        if (
          flags.functions &&
          !checkFunctionProof(request, name, process.env.HHR_DEVICE_BRIDGE_SECRET ?? '')
        ) {
          allowed = false;
        } else if (bootstrap.has(name) || !flags.device) {
          allowed = true;
        } else {
          const bearer = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '');
          if (bearer?.[1]) {
            const token = await services.auth.verifyIdToken(bearer[1], true);
            allowed =
              hasDeviceSession(policy, token, Date.now()) &&
              (!flags.functions ||
                policy.deviceSessions[token.uid].ip === request.headers['x-hhr-ip']);
          }
        }
      } catch {
        // An unavailable policy or invalid token must never reach the Admin SDK handler.
      }
      if (!allowed) {
        response.setHeader('Cache-Control', 'private, no-store');
        response.status(403).json({
          error: { status: 'PERMISSION_DENIED', message: 'Se requiere un equipo autorizado.' },
        });
        return;
      }
      return Reflect.apply(target, receiver, args);
    },
  });
}

module.exports = { POLICY, guardEndpoint, hasDeviceSession };
