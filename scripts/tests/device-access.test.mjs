import assert from 'node:assert/strict';
import { test } from 'node:test';
import deviceAccess from '../../netlify/functions/device-access.js';
import { createHash, createHmac, generateKeyPairSync, sign } from 'node:crypto';
import {
  authorizeDevice,
  readEnvelope,
  verifyAssertion,
} from '../../functions/lib/auth/deviceAccess.js';

const origin = 'https://test.example.org';

test('only Netlify connection metadata can authorize a signed request', async t => {
  const secret = 'f'.repeat(32);
  const env = {
    HHR_DEVICE_ORIGIN: origin,
    HHR_DEVICE_BRIDGE_SECRET: secret,
    HHR_ALLOWED_IPS: '192.0.2.10',
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const send = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const envelope = readEnvelope(
      Buffer.from(options.body),
      options.headers['X-HHR-Signature'],
      secret,
      Date.now()
    );
    assert.equal(envelope.ip, '192.0.2.10');
    return Response.json({ expiresAt: Date.now() + 10000 });
  });
  const request = () =>
    new Request(origin + '/.netlify/functions/device-access', {
      method: 'POST',
      headers: { origin, authorization: 'Bearer token', 'x-forwarded-for': '192.0.2.10' },
      body: JSON.stringify({ action: 'start' }),
    });
  assert.equal((await deviceAccess(request(), { ip: '192.0.2.11' })).status, 403);
  assert.equal(send.mock.callCount(), 0);
  assert.equal((await deviceAccess(request(), { ip: '192.0.2.10' })).status, 200);
  assert.equal(send.mock.callCount(), 1);
});
const hash = data => createHash('sha256').update(data).digest();
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const key = {
  id: 'YWJj',
  spki: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
  counter: 0,
};

function assertion(challenge, flags = 5, clientOrigin = origin) {
  const data = Buffer.from(
    JSON.stringify({ type: 'webauthn.get', challenge, origin: clientOrigin })
  );
  const auth = Buffer.concat([hash(new URL(origin).hostname), Buffer.from([flags, 0, 0, 0, 1])]);
  const signature = sign('sha256', Buffer.concat([auth, hash(data)]), privateKey);
  return {
    id: key.id,
    clientDataJSON: data.toString('base64url'),
    authenticatorData: auth.toString('base64url'),
    signature: signature.toString('base64url'),
  };
}

test('rejects foreign origin, stale challenge, backup eligibility, missing UV and replayed counter', () => {
  const valid = assertion('nonce');
  assert.equal(verifyAssertion(valid, key, 'nonce', origin), 1);
  for (const invalid of [
    assertion('other'),
    assertion('nonce', 1),
    assertion('nonce', 13),
    assertion('nonce', 5, 'https://other.example.org'),
    { ...valid, signature: 'YWJj' },
    { ...valid, id: 'other' },
  ])
    assert.throws(() => verifyAssertion(invalid, key, 'nonce', origin));
  assert.throws(() => verifyAssertion(valid, { ...key, counter: 1 }, 'nonce', origin));
});

test('the bridge requires a fresh signature over the entire request', () => {
  const secret = 'a'.repeat(32);
  const body = Buffer.from(JSON.stringify({ timestamp: 5000, ip: '192.0.2.10' }));
  const sig = createHmac('sha256', secret).update(body).digest('hex');
  assert.equal(readEnvelope(body, sig, secret, 5000).ip, '192.0.2.10');
  assert.throws(() => readEnvelope(body, sig, secret, 35001));
  assert.throws(() => readEnvelope(body, '', secret, 5000));
  assert.throws(() => readEnvelope(Buffer.concat([body, Buffer.from(' ')]), sig, secret, 5000));
});

test('an enrolled key remains pending until approval and each challenge works once', async () => {
  const ip = '192.0.2.10';
  const expiry = Date.now() + 600000;
  const record = {
    enabled: true,
    ips: [ip, '192.0.2.11'],
    expiresAt: expiry,
    enrollmentExpiresAt: expiry,
  };
  let grant;
  const services = {
    auth: { verifyIdToken: async () => ({ uid: 'user', auth_time: 123 }) },
    resolveRole: async () => 'admin',
    firestore: {
      doc: path => path,
      runTransaction: fn =>
        fn({
          get: async () => ({ data: () => record }),
          update: (_, changes) => Object.assign(record, changes),
          set: (_, data) => {
            grant = data.deviceSessions.user;
          },
        }),
    },
  };
  const call = (payload, address = ip) =>
    authorizeDevice(services, { authorization: 'Bearer token', ip: address, payload }, origin);
  const start = { action: 'start' };
  const enrollment = await call(start);
  assert.equal(enrollment.register, true);
  await assert.rejects(call({ action: 'register', challenge: 'wrong', ...key }));
  delete record.enrollmentExpiresAt;
  await assert.rejects(
    call({ action: 'register', challenge: enrollment.options.challenge, ...key })
  );
  record.enrollmentExpiresAt = expiry;
  await call({ action: 'register', challenge: enrollment.options.challenge, ...key });
  assert.equal(grant, undefined);
  await assert.rejects(call(start));
  record.keys = [{ ...record.pending, ips: [ip], expiresAt: expiry }];
  record.pending = null;
  await assert.rejects(call(start, '192.0.2.11'));
  const { options } = await call(start);
  const proof = { action: 'verify', ...assertion(options.challenge) };
  await call(proof);
  assert.equal(grant.authTime, 123);
  assert.equal(grant.expiresAt, expiry);
  await assert.rejects(call(proof));
  record.enabled = false;
  await assert.rejects(call(start));
});
