const { timingSafeEqual } = require('node:crypto');
const { HttpsError, onRequest } = require('firebase-functions/v2/https');
const {
  ACCESS,
  PRIVATE,
  POLICY,
  PROTECTED,
  protectedRole,
  digest,
  normalizeRut,
  hasCurrentAccountSession,
} = require('../accounts/accountPolicy');
const { HOSPITAL_ID, resolveFirebaseProjectId } = require('../runtime/runtimeConfig');
const { SANTIAGO_REGION, createSantiagoCallable } = require('../runtime/santiagoCallable');
const { isAdminOrHospitalNurseRole, isAdminRole } = require('../auth/rolePredicates');
const { createEpisodeRadiology } = require('../mmrad/episodeRadiology');
const { createEpisodeLabBridge } = require('../laboratory/episodeLabBridge');
const { createSlidingRateLimiter } = require('../http/santiagoHttpBoundary');
const { labProxySecrets } = require('../laboratory/labProxySantiago');
const { extractTrustedClientIp } = require('../http/trustedClientIp');
const { createEpisodeLabs } = require('./episodeLabs');
const { createHandler } = require('./nursingHandoffExtension');

const DEVICE_HANDOFF_RATE_LIMIT_PER_MINUTE = 120;

const project = 'hhr-pruebas';
const collection = 'hhr_nursing_handoff_devices';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hex = /^[a-f0-9]{64}$/;
const denied = () =>
  new HttpsError('permission-denied', 'La cuenta HHR no tiene acceso a Entrega de turno.');
const disconnected = () =>
  new HttpsError('unauthenticated', 'Este equipo no tiene una llave vigente para ese RUN.');
const enrollmentError = () =>
  new HttpsError('failed-precondition', 'El registro de este equipo no está disponible.');

function compareHash(left, right) {
  return (
    typeof left === 'string' &&
    hex.test(left) &&
    timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'))
  );
}

function normalizedRunHash(value) {
  try {
    return digest(normalizeRut(value));
  } catch {
    throw disconnected();
  }
}

function createDeviceHandoffHandlers({
  firestore,
  auth,
  Timestamp,
  FieldValue,
  now = Date.now,
  labBridge,
  mmrad,
}) {
  const devices = firestore.collection(collection);
  const accounts = firestore.collection(ACCESS);

  const accountPolicy = firestore.doc(POLICY);
  const legacyRoles = firestore.collection('config').doc('roles');
  const administratorIdentity = firestore.collection(PRIVATE).doc('nursingHandoffAdministrator');
  const read = ref => ref.get();

  async function loadUser(uid) {
    const user = await auth.getUser(uid).catch(error => {
      if (error.code === 'auth/user-not-found') throw denied();
      throw error;
    });
    if (user.disabled || !user.email) throw denied();
    return user;
  }

  async function administratorRunHash(user, uid, get) {
    const email = user.email.toLowerCase();
    if (
      !isAdminRole(PROTECTED[email]) ||
      !user.emailVerified ||
      !user.providerData?.some(
        provider => provider.providerId === 'google.com' && provider.email?.toLowerCase() === email
      )
    ) {
      throw denied();
    }
    const [policySnapshot, identity] = await Promise.all([
      get(accountPolicy),
      get(administratorIdentity),
    ]);
    const policy = policySnapshot.data();
    const role = policy?.enabled
      ? protectedRole(policy, {
          auth: {
            uid,
            token: { email, email_verified: true, firebase: { sign_in_provider: 'google.com' } },
          },
        })
      : (await get(legacyRoles)).data()?.[email];
    const runHash = identity.data()?.runHash;
    if (!isAdminRole(role) || typeof runHash !== 'string' || !hex.test(runHash)) throw denied();
    return runHash;
  }

  function assertManagedHandoffAccount(account, version) {
    if (
      account?.status !== 'active' ||
      account.credentialOperation ||
      !isAdminOrHospitalNurseRole(account.role) ||
      account.hospitalId !== HOSPITAL_ID
    )
      throw denied();
    if (account.version !== version) throw disconnected();
  }

  function validAuthorizationTime(authenticatedAt, user) {
    if (!Number.isFinite(authenticatedAt)) return false;
    const revokedAt = Date.parse(user.tokensValidAfterTime);
    return !Number.isFinite(revokedAt) || Math.floor(authenticatedAt / 1000) > revokedAt / 1000;
  }

  const GRANT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

  function isGrantCurrent(grant, user) {
    if (!validAuthorizationTime(grant.authenticatedAt, user)) return false;
    const expiresAt = Number.isFinite(grant.expiresAt)
      ? grant.expiresAt
      : Number.isFinite(grant.issuedAt)
        ? grant.issuedAt + GRANT_TTL_MS
        : 0;
    return now() < expiresAt;
  }

  async function assertGrantAccess(uid, user, grant, get) {
    if (isAdminRole(grant.role)) {
      const runHash = await administratorRunHash(user, uid, get);
      if (!compareHash(grant.runHash, runHash)) throw disconnected();
      return grant.role;
    }
    const account = (await get(accounts.doc(uid))).data();
    assertManagedHandoffAccount(account, grant.version);
    return account.role;
  }

  async function register(data, context) {
    const { deviceId, challenge } = data ?? {};
    if (
      typeof deviceId !== 'string' ||
      !uuid.test(deviceId) ||
      typeof challenge !== 'string' ||
      !hex.test(challenge)
    ) {
      throw new HttpsError('invalid-argument', 'Registro de equipo inválido.');
    }
    const { uid, token } = context.auth ?? {};
    if (typeof uid !== 'string' || !Number.isSafeInteger(token?.auth_time) || token.auth_time <= 0)
      throw denied();
    const managed = uid.startsWith('hhrn_');
    const user = await loadUser(uid);
    const authTime = token.auth_time * 1000;
    if (
      authTime > now() + 60_000 ||
      !validAuthorizationTime(authTime, user) ||
      (!managed &&
        (token.firebase?.sign_in_provider !== 'google.com' ||
          token.email_verified !== true ||
          token.email?.toLowerCase() !== user.email.toLowerCase()))
    ) {
      throw denied();
    }
    return firestore.runTransaction(async tx => {
      const ref = devices.doc(deviceId);
      const registration = managed
        ? await managedRegistration(uid, context, tx)
        : await administratorRegistration(uid, user, tx);
      const grant = (await tx.get(ref)).data();
      if (grant) {
        if (
          grant.uid === uid &&
          isGrantCurrent(grant, user) &&
          grant.role === registration.role &&
          grant.version === registration.version &&
          compareHash(grant.runHash, registration.runHash) &&
          compareHash(grant.proofHash, challenge)
        )
          return { registered: true };
        throw enrollmentError();
      }
      const issuedAt = now();
      const expiresAt = issuedAt + GRANT_TTL_MS;
      tx.create(ref, {
        uid,
        ...registration,
        proofHash: challenge,
        authenticatedAt: authTime,
        issuedAt,
        expiresAt,
        expireAt: new Date(expiresAt + 24 * 60 * 60 * 1000),
      });
      return { registered: true };
    });
  }

  async function managedRegistration(uid, context, tx) {
    const [access, identity] = await Promise.all([
      tx.get(accounts.doc(uid)),
      tx.get(firestore.collection(PRIVATE).doc(uid)),
    ]);
    const account = access.data();
    if (!hasCurrentAccountSession(account, context, now())) throw denied();
    assertManagedHandoffAccount(account, account.version);
    return { version: account.version, runHash: normalizedRunHash(identity.data()?.rut) };
  }

  async function administratorRegistration(uid, user, tx) {
    const runHash = await administratorRunHash(user, uid, ref => tx.get(ref));
    return { role: 'admin', runHash };
  }

  async function loadGrantUser(grant) {
    const user = await loadUser(grant.uid);
    if (!isGrantCurrent(grant, user)) throw disconnected();
    return user;
  }

  async function authorize(data) {
    const { deviceId, proof, professionalRun } = data ?? {};
    if (
      typeof deviceId !== 'string' ||
      !uuid.test(deviceId) ||
      typeof proof !== 'string' ||
      !hex.test(proof)
    )
      throw disconnected();
    const runHash = normalizedRunHash(professionalRun);
    const ref = devices.doc(deviceId);
    const nowProofHash = digest(proof);
    const grant = (await ref.get()).data();
    if (
      !grant ||
      !compareHash(grant.proofHash, nowProofHash) ||
      !compareHash(grant.runHash, runHash)
    )
      throw disconnected();
    const { uid } = grant;
    const user = await loadGrantUser(grant);
    const role = await assertGrantAccess(uid, user, grant, read);
    return {
      auth: { uid, token: { email: user.email } },
      deviceId,
      grant,
      role,
      proofHash: nowProofHash,
    };
  }

  async function assertWriteAccess(actor, tx) {
    const grant = (await tx.get(devices.doc(actor.deviceId))).data();
    if (
      !grant ||
      grant.uid !== actor.auth.uid ||
      grant.role !== actor.grant.role ||
      grant.version !== actor.grant.version ||
      !compareHash(grant.runHash, actor.grant.runHash) ||
      !compareHash(grant.proofHash, actor.proofHash)
    )
      throw disconnected();
    const user = await loadGrantUser(grant);
    await assertGrantAccess(actor.auth.uid, user, grant, ref => tx.get(ref));
  }
  async function assertLabProfile(actor, get) {
    if (!isAdminRole(actor.grant.role)) {
      const profile = (await get(firestore.collection(PRIVATE).doc(actor.auth.uid))).data();
      if (!compareHash(actor.grant.runHash, normalizedRunHash(profile?.rut))) throw disconnected();
    }
  }
  const radiology = createEpisodeRadiology(mmrad);
  const remoteLabs = createEpisodeLabBridge(labBridge);
  const labs = createEpisodeLabs({
    firestore,
    authorize,
    now,
    async assertWriteAccess(actor, tx) {
      await assertWriteAccess(actor, tx);
      await assertLabProfile(actor, ref => tx.get(ref));
    },
  });
  const edit = createHandler({
    firestore,
    Timestamp,
    FieldValue,
    authorize,
    assertWriteAccess,
    clinicalNow: () => new Date(now()),
    origin: 'eloisa_nursing_handoff_device',
    census: 'censo de HHR',
  });
  return {
    register,
    async operate(data) {
      if (['mmrad-list', 'mmrad-text', 'mmrad-pdf'].includes(data?.action)) {
        const actor = await authorize(data);
        await assertLabProfile(actor, read);
        const result = await radiology(actor, data);
        const current = await authorize(data);
        if (current.auth.uid !== actor.auth.uid || current.role !== actor.role)
          throw disconnected();
        await assertLabProfile(current, read);
        return result;
      }
      if (['labs-read', 'labs-select', 'labs-sync'].includes(data?.action)) return labs(data);
      if (
        ['labs-remote-start', 'labs-remote-poll', 'labs-remote-list', 'labs-remote-pdf'].includes(
          data?.action
        )
      ) {
        const actor = await authorize(data);
        await assertLabProfile(actor, read);
        const result = await remoteLabs(actor, data);
        if (data.action === 'labs-remote-pdf' || data.action === 'labs-remote-list') {
          const current = await authorize(data);
          if (current.auth.uid !== actor.auth.uid) throw disconnected();
          await assertLabProfile(current, read);
        }
        return result;
      }
      if (data?.action === 'status') {
        await authorize(data);
        return { authorized: true };
      }
      if (data?.action === 'disconnect') {
        const actor = await authorize(data);
        await devices.doc(actor.deviceId).delete();
        return { disconnected: true };
      }
      return edit(data);
    },
  };
}

function createNursingHandoffDeviceFunctions(deps, env = process.env) {
  const sourceOrigin = env.HHR_NURSING_HANDOFF_DEVICE_ORIGIN;
  if (
    env.GCLOUD_PROJECT !== project ||
    deps.auth.app.options.projectId !== project ||
    env.FUNCTIONS_EMULATOR === 'true' ||
    !/^chrome-extension:\/\/[a-p]{32}$/.test(sourceOrigin ?? '')
  )
    return {};
  const { operate, register } = createDeviceHandoffHandlers(deps);
  const isDeviceRateLimited = createSlidingRateLimiter(DEVICE_HANDOFF_RATE_LIMIT_PER_MINUTE);
  return {
    registerNursingHandoffDeviceSantiago: createSantiagoCallable(register, {
      memory: '256MiB',
      concurrency: 1,
      maxInstances: 10,
      timeoutSeconds: 60,
    }),
    nursingHandoffDeviceSantiago: onRequest(
      {
        region: SANTIAGO_REGION,
        invoker: 'public',
        secrets: [...labProxySecrets, 'MMRAD_USERNAME', 'MMRAD_PASSWORD'],
        serviceAccount: `${resolveFirebaseProjectId()}@appspot.gserviceaccount.com`,
        memory: '256MiB',
        cpu: 'gcf_gen1',
        concurrency: 1,
        minInstances: 0,
        maxInstances: 10,
        timeoutSeconds: 60,
      },
      async (req, res) => {
        res.set({
          Vary: 'Origin',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        try {
          if (req.get('origin') !== sourceOrigin) throw denied();
          res.set('Access-Control-Allow-Origin', sourceOrigin);
          if (req.method === 'OPTIONS') {
            res.set({
              'Access-Control-Allow-Methods': 'POST, OPTIONS',
              'Access-Control-Allow-Headers': 'Content-Type',
            });
            res.status(204).end();
            return;
          }
          if (req.method !== 'POST') {
            res
              .set('Allow', 'POST, OPTIONS')
              .status(405)
              .json({
                error: {
                  status: 'METHOD_NOT_ALLOWED',
                  message: 'Usa POST para consultar la entrega.',
                },
              });
            return;
          }
          const clientKey = `ip:${extractTrustedClientIp(req) || 'unknown'}`;
          if (isDeviceRateLimited(clientKey)) {
            throw new HttpsError(
              'resource-exhausted',
              'Demasiadas solicitudes de entrega en este equipo. Espera un momento.'
            );
          }
          const data = req.body?.data;
          if (
            !req.is('application/json') ||
            !data ||
            typeof data !== 'object' ||
            Array.isArray(data)
          ) {
            throw new HttpsError('invalid-argument', 'Se requiere una solicitud JSON válida.');
          }
          res.json({ result: await operate(data) });
        } catch (error) {
          const failure =
            error instanceof HttpsError
              ? error
              : new HttpsError('internal', 'HHR no pudo procesar la entrega de turno.');
          res.status(failure.httpErrorCode.status).json({ error: failure.toJSON() });
        }
      }
    ),
  };
}

module.exports = { createDeviceHandoffHandlers, createNursingHandoffDeviceFunctions };
