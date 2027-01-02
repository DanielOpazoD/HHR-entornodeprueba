import { test } from 'node:test';
import assert from 'node:assert/strict';
import { managedAccess } from '../../netlify/edge-functions/firebase-gateway.js';
import { readEnvelope } from '../../functions/lib/auth/deviceAccess.js';
import {
  administer,
  readPolicy,
  checkFunctionProof,
  gatewayCredential,
} from '../../functions/lib/auth/networkPolicy.js';
import { guardEndpoint } from '../../functions/lib/auth/deviceSession.js';

const env = {
  origin: 'https://test.example.org',
  secret: 'f'.repeat(32),
  allowedIps: '192.0.2.1,192.0.2.2',
};
const ip = '192.0.2.1';
const other = '192.0.2.2';
const base = env.origin + '/api/hhr-firebase/';
const flags = { site: false, functions: true, firestore: true, storage: true, device: false };
const context = (address = ip) => ({ ip: address, next: () => new Response('site') });

function fakeGateway(t, upstream, status = flags) {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).endsWith('/deviceAccessSantiago')) {
      const envelope = readEnvelope(
        Buffer.from(options.body),
        options.headers['X-HHR-Signature'],
        env.secret,
        Date.now()
      );
      assert.equal(envelope.scope, 'gateway');
      if (envelope.payload.action === 'status') return Response.json(status);
      assert.equal(envelope.authorization, 'Bearer original');
      return Response.json({ idToken: 'internal-only' });
    }
    return upstream(new URL(url), options);
  });
}

test('site and protected operations use the platform IP independently of forwarded headers', async t => {
  let upstream = 0;
  fakeGateway(t, () => {
    upstream++;
    return new Response('ok');
  });
  const denied = context('192.0.2.9');
  const headers = { 'X-Forwarded-For': ip, authorization: 'Bearer original' };
  assert.equal((await managedAccess(new Request(env.origin), denied, env)).status, 200);
  for (const path of [
    'firestore/v1/projects/hhr-pruebas/databases/(default)/documents/config/roles',
    'storage/v0/b/hhr-pruebas.firebasestorage.app/o/file',
    'functions/checkUserRoleSantiago',
  ]) {
    assert.equal(
      (await managedAccess(new Request(base + path, { headers }), denied, env)).status,
      403
    );
  }
  assert.equal(upstream, 0);
  assert.equal(
    (
      await managedAccess(
        new Request(base + 'firestore/v1/projects/other/databases/(default)/documents/a'),
        context(),
        env
      )
    ).status,
    403
  );
  assert.equal(
    (await managedAccess(new Request(base + 'functions/deviceAccessSantiago'), context(), env))
      .status,
    403
  );
});

test('WebChannel requires the approved IP at initialization, polling, writes and termination', async t => {
  let upstream = 0;
  fakeGateway(t, (url, options) => {
    upstream++;
    assert.equal(url.hostname, 'firestore.googleapis.com');
    if (!url.searchParams.has('SID')) {
      const form = new URLSearchParams(new TextDecoder().decode(options.body));
      assert.equal(form.get('headers'), 'Authorization:Bearer internal-only\r\n');
    }
    return new Response('ok', { headers: { 'x-http-session-id': 'session-1' } });
  });
  const path =
    base +
    'firestore/google.firestore.v1.Firestore/Listen/channel?database=projects/hhr-pruebas/databases/(default)';
  const body = new URLSearchParams({ headers: 'Authorization:Bearer original\r\n', count: '1' });
  const start = await managedAccess(new Request(path, { method: 'POST', body }), context(), env);
  assert.equal(start.status, 200);
  const cookie = start.headers.get('set-cookie').split(';')[0];
  const next = path + '&SID=abc&gsessionid=session-1';
  for (const method of ['GET', 'POST']) {
    const call = address =>
      managedAccess(new Request(next, { method, headers: { cookie } }), context(address), env);
    assert.equal((await call(ip)).status, 200);
    assert.equal((await call(other)).status, 403);
    assert.equal((await call('192.0.2.3')).status, 403);
  }
  assert.equal((await managedAccess(new Request(next), context(), env)).status, 403);
  assert.equal(upstream, 3);
});

test('Storage strips download credentials and rejects token URLs', async t => {
  fakeGateway(t, (url, options) => {
    assert.equal(options.headers.get('authorization'), 'Firebase internal-only');
    assert.equal(url.hostname, 'firebasestorage.googleapis.com');
    return Response.json({ name: 'test', downloadTokens: 'private' });
  });
  const path = base + 'storage/v0/b/hhr-pruebas.appspot.com/o/test';
  const headers = { authorization: 'Firebase original' };
  const result = await managedAccess(new Request(path, { headers }), context(), env);
  assert.deepEqual(await result.json(), { name: 'test' });
  assert.equal(
    (await managedAccess(new Request(path + '?token=test', { headers }), context(), env)).status,
    403
  );
});

test('function proof binds the caller, IP, operation and entire body; direct calls are blocked', async t => {
  const original = process.env.HHR_DEVICE_BRIDGE_SECRET;
  process.env.HHR_DEVICE_BRIDGE_SECRET = env.secret;
  t.after(() => {
    if (original === undefined) delete process.env.HHR_DEVICE_BRIDGE_SECRET;
    else process.env.HHR_DEVICE_BRIDGE_SECRET = original;
  });
  const name = 'checkUserRoleSantiago';
  let calls = 0;
  const handler = Object.assign(
    () => {
      calls++;
    },
    { __endpoint: { callableTrigger: {} } }
  );
  const services = {
    firestore: {
      doc: () => ({
        get: async () => ({ data: () => ({ networkControls: { functions: true } }) }),
      }),
    },
  };
  const endpoint = guardEndpoint(name, handler, services);
  const response = {
    setHeader() {},
    status(code) {
      assert.equal(code, 403);
      return this;
    },
    json() {},
  };
  fakeGateway(t, async (url, options) => {
    const req = {
      method: options.method,
      headers: Object.fromEntries(options.headers),
      rawBody: Buffer.from(options.body),
    };
    assert.equal(checkFunctionProof(req, name, env.secret), true);
    assert.equal(checkFunctionProof(req, 'other', env.secret), false);
    await endpoint(req, response);
    await endpoint({ ...req, rawBody: Buffer.from('different') }, response);
    await endpoint({ ...req, headers: { ...req.headers, 'x-hhr-ip': other } }, response);
    await endpoint({ ...req, headers: { authorization: 'Bearer original' } }, response);
    return new Response('ok');
  });
  const request = new Request(base + 'functions/' + name, {
    method: 'POST',
    headers: { authorization: 'Bearer original', 'x-hhr-ip': other },
    body: '{"data":{}}',
  });
  assert.equal((await managedAccess(request, context(), env)).status, 200);
  assert.equal(calls, 1);
});

test('administrators change one switch at a time, with revision and audit checks', async () => {
  const policy = { enabled: true, protectedRoles: { admin: 'admin' } };
  const audit = [];
  const token = { uid: 'admin', auth_time: Math.floor(Date.now() / 1000) };
  const services = {
    resolveRole: async () => 'admin',
    gatewayReady: true,
    firestore: {
      doc: () => 'policy',
      collection: () => ({ doc: () => 'audit' }),
      runTransaction: fn =>
        fn({
          get: async () => ({ data: () => policy }),
          set: (_, changes) => Object.assign(policy, changes),
          create: (_, event) => audit.push(event),
        }),
    },
  };
  const off = { site: false, device: false, functions: false, firestore: false, storage: false };
  const initial = { flags: off, revision: 0 };
  assert.deepEqual(readPolicy({}), initial);
  assert.deepEqual(await administer(services, token, ip, { action: 'settings' }), initial);
  assert.equal(audit.length, 0);
  assert.equal(policy.networkControls, undefined);
  const update = { action: 'update', control: 'storage', enabled: true, revision: 0 };
  await assert.rejects(
    administer({ ...services, resolveRole: async () => 'viewer' }, token, ip, update)
  );
  await assert.rejects(administer({ ...services, gatewayReady: false }, token, ip, update));
  await assert.rejects(administer(services, token, ip, { ...update, control: 'device' }));
  const result = await administer(services, token, ip, update);
  assert.equal(result.flags.storage, true);
  assert.equal(result.flags.firestore, false);
  assert.equal(result.revision, 1);
  await assert.rejects(administer(services, token, ip, { ...update, control: 'firestore' }));
  assert.equal(audit.length, 1);
  assert.equal(policy.enabled, true);
  assert.deepEqual(readPolicy(policy), result);
  await administer(services, token, ip, { ...update, enabled: false, revision: 1 });
  assert.equal(policy.networkControls.storage, false);
  assert.equal(audit.length, 2);
  policy.deviceSessions = {
    admin: { authTime: token.auth_time, ip, expiresAt: Date.now() + 60000 },
  };
  for (const control of ['site', 'functions', 'firestore', 'device']) {
    const revision = audit.length;
    const on = await administer(services, token, ip, { ...update, control, revision });
    assert.deepEqual(on.flags, { ...off, [control]: true });
    const result = await administer(services, token, ip, {
      ...update,
      control,
      enabled: false,
      revision: on.revision,
    });
    assert.deepEqual(result.flags, off);
    assert.equal(result.revision, revision + 2);
    assert.equal(policy.protectedRoles.admin, 'admin');
  }
  assert.equal(audit.length, 10);
});

test('the delegated credential never comes from the browser or an unapproved login', async t => {
  const original = process.env.HHR_GATEWAY_FIREBASE_API_KEY;
  process.env.HHR_GATEWAY_FIREBASE_API_KEY = 'test';
  t.after(() => {
    if (original === undefined) delete process.env.HHR_GATEWAY_FIREBASE_API_KEY;
    else process.env.HHR_GATEWAY_FIREBASE_API_KEY = original;
  });
  const token = {
    uid: 'user',
    email: 'user@example.test',
    email_verified: true,
    auth_time: 22,
    firebase: { sign_in_provider: 'google.com' },
  };
  const policy = {
    deviceMode: 'enforce',
    deviceSessions: { user: { authTime: 22, expiresAt: Date.now() + 60000, ip } },
  };
  let issued;
  const services = {
    resolveRole: async () => 'viewer',
    auth: {
      createCustomToken: async (uid, claims) => {
        issued = { uid, ...claims };
        return 'custom';
      },
      verifyIdToken: async () => ({
        ...token,
        ...issued,
        firebase: { sign_in_provider: 'custom' },
      }),
    },
  };
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ idToken: 'server-token', refreshToken: 'never-returned' })
  );
  await assert.rejects(gatewayCredential(services, token, other, policy));
  await assert.rejects(gatewayCredential(services, { ...token, hhrGateway: true }, ip, policy));
  assert.deepEqual(await gatewayCredential(services, token, ip, policy), {
    idToken: 'server-token',
  });
  assert.equal(issued.hhrGatewayLogin, 22);
  assert.equal(issued.role, undefined);
});

test('malformed policy cannot silently deactivate a control', () => {
  for (const networkControls of [
    null,
    [],
    false,
    { storage: null },
    { site: 1 },
    { revision: null },
  ]) {
    assert.throws(() => readPolicy({ networkControls }));
  }
  assert.equal(readPolicy({}).flags.storage, false);
});

for (const storage of [false, true]) {
  test(
    'Storage handles private multipart uploads, ranged reads and deletion with storage=' + storage,
    async t => {
      const bucket = 'hhr-pruebas.firebasestorage.app';
      const name = 'reminders/hhr/example/tab-uno-foto.png';
      const path = base + 'storage/v0/b/' + bucket + '/o';
      const object = path + '/' + encodeURIComponent(name);
      const headers = { authorization: 'Firebase original' };
      const multipart = '--example\r\nContent-Type: image/png\r\n\r\nexample\r\n--example--';
      let calls = 0;
      fakeGateway(
        t,
        (url, options) => {
          calls++;
          assert.equal(
            options.headers.get('authorization'),
            storage ? 'Firebase internal-only' : 'Firebase original'
          );
          if (options.method === 'POST') {
            assert.equal(url.searchParams.get('name'), name);
            assert.equal(options.headers.get('x-goog-upload-protocol'), 'multipart');
            assert.equal(new TextDecoder().decode(options.body), multipart);
            return Response.json({
              name,
              generation: '42',
              downloadTokens: 'private',
              metadata: { firebaseStorageDownloadTokens: 'secret', module: 'reminders' },
            });
          }
          assert.equal(url.pathname, '/v0/b/' + bucket + '/o/' + encodeURIComponent(name));
          if (options.method === 'DELETE') return new Response(null, { status: 204 });
          assert.equal(url.search, '?alt=media');
          assert.equal(options.headers.get('range'), 'bytes=0-500');
          return new Response(new Uint8Array([137, 80, 78, 71]), {
            status: 206,
            headers: { 'content-type': 'image/png', 'content-range': 'bytes 0-3/4' },
          });
        },
        { ...flags, storage }
      );
      const upload = await managedAccess(
        new Request(path + '?name=' + encodeURIComponent(name), {
          method: 'POST',
          headers: {
            ...headers,
            'X-Goog-Upload-Protocol': 'multipart',
            'Content-Type': 'multipart/related; boundary=example',
          },
          body: multipart,
        }),
        context(),
        env
      );
      assert.deepEqual(await upload.json(), {
        name,
        generation: '42',
        metadata: { module: 'reminders' },
      });
      const read = new Request(object + '?alt=media', {
        headers: { ...headers, range: 'bytes=0-500' },
      });
      const image = await managedAccess(read, context(), env);
      assert.equal(image.status, 206);
      assert.equal(image.headers.get('content-type'), 'image/png');
      assert.equal(image.headers.get('content-range'), 'bytes 0-3/4');
      assert.equal(image.headers.get('cache-control'), 'private, no-store');
      assert.deepEqual([...new Uint8Array(await image.arrayBuffer())], [137, 80, 78, 71]);
      assert.equal(
        (await managedAccess(new Request(object, { method: 'DELETE', headers }), context(), env))
          .status,
        204
      );
      if (storage) {
        assert.equal((await managedAccess(read, context('192.0.2.9'), env)).status, 403);
        assert.equal(
          (await managedAccess(new Request(object + '?alt=media'), context(), env)).status,
          403
        );
      }
      assert.equal(calls, 3);
    }
  );
}

test('HTTP secret binding is opt-in, preserves existing secrets and never duplicates them', t => {
  const original = process.env.HHR_GATEWAY_READY;
  t.after(() => {
    if (original === undefined) delete process.env.HHR_GATEWAY_READY;
    else process.env.HHR_GATEWAY_READY = original;
  });
  const endpoint = { httpsTrigger: {}, secretEnvironmentVariables: [{ key: 'EXISTING' }] };
  const handler = Object.assign(() => {}, { __endpoint: endpoint });
  delete process.env.HHR_GATEWAY_READY;
  guardEndpoint('clinical', handler, {});
  assert.deepEqual(endpoint.secretEnvironmentVariables, [{ key: 'EXISTING' }]);
  process.env.HHR_GATEWAY_READY = 'true';
  guardEndpoint('clinical', handler, {});
  guardEndpoint('clinical', handler, {});
  assert.deepEqual(endpoint.secretEnvironmentVariables, [
    { key: 'EXISTING' },
    { key: 'HHR_DEVICE_BRIDGE_SECRET' },
  ]);
});

test('a prepared gateway with all controls OFF admits other networks without delegating a token', async t => {
  const off = readPolicy({ enabled: true }).flags;
  const outside = context('192.0.2.99');
  const forwarded = [];
  fakeGateway(
    t,
    (url, options) => {
      forwarded.push([url.hostname, options.headers.get('authorization')]);
      return new Response('ok');
    },
    off
  );
  assert.equal(await (await managedAccess(new Request(env.origin), outside, env)).text(), 'site');
  assert.deepEqual(await (await managedAccess(new Request(base + 'status'), outside, env)).json(), {
    device: false,
  });
  for (const path of [
    'firestore/v1/projects/hhr-pruebas/databases/(default)/documents/config/roles',
    'storage/v0/b/hhr-pruebas.appspot.com/o/avatar?alt=media',
    'functions/checkUserRoleSantiago',
  ]) {
    const request = new Request(base + path, { headers: { authorization: 'Bearer original' } });
    assert.equal((await managedAccess(request, outside, env)).status, 200);
  }
  assert.equal(forwarded.length, 3);
  assert.ok(forwarded.every(([, authorization]) => authorization === 'Bearer original'));
});
