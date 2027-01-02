import { test } from 'node:test';
import assert from 'node:assert/strict';
import access, { networkDecision } from '../../netlify/edge-functions/network-access.js';

test('exact IP matches, including canonical IPv6 and IPv4-mapped addresses', () => {
  const list = '192.0.2.10, 2001:db8::1';
  for (const ip of ['192.0.2.10', '::ffff:c000:20a', '2001:0DB8:0:0:0:0:0:1']) {
    assert.equal(networkDecision(ip, 'enforce', list), 'allow');
  }
  for (const ip of ['192.0.2.11', '192.0.2.010', '2001:db8::2', undefined]) {
    assert.equal(networkDecision(ip, 'enforce', list), 'deny');
  }
});

test('invalid modes and incomplete active settings fail closed', () => {
  for (const local of [
    '10.1.1.2',
    '127.0.0.1',
    '192.168.1.2',
    '::ffff:10.1.1.2',
    '::1',
    'fc00::a',
    'fe80::1',
  ]) {
    assert.equal(networkDecision(local, 'enforce', local), 'invalid');
  }
  for (const list of [undefined, '', '192.0.2.10,', '192.0.2.10,0.0.0.0/0', '*']) {
    assert.equal(networkDecision('192.0.2.10', 'enforce', list), 'invalid');
  }
  for (const mode of ['', 'OFF', 'invalid']) {
    assert.equal(networkDecision('192.0.2.10', mode, '192.0.2.10'), 'invalid');
  }
});

test('an unconfigured installation behaves like OFF without accessing the IP inventory', async t => {
  t.after(() => delete globalThis.Netlify);
  for (const mode of [undefined, 'off']) {
    globalThis.Netlify = {
      env: {
        get(key) {
          assert.equal(key, 'HHR_NETWORK_MODE');
          return mode;
        },
      },
    };
    assert.equal(networkDecision(undefined, mode, undefined), 'off');
    for (const path of ['/', '/assets/app.js', '/.netlify/functions/firebase-config']) {
      const response = await access(new Request('https://example.test' + path), {
        next: () => new Response('app'),
      });
      assert.equal(await response.text(), 'app');
    }
  }
});

test('forwarding headers cannot override the connection for any route', async t => {
  const env = { HHR_NETWORK_MODE: 'enforce', HHR_ALLOWED_IPS: '192.0.2.10' };
  globalThis.Netlify = { env: { get: key => env[key] } };
  t.after(() => delete globalThis.Netlify);
  const ctx = { ip: '192.0.2.11', next: () => new Response('ok') };
  for (const path of [
    '/',
    '/assets/app.js',
    '/.netlify/functions/firebase-config',
    '/api/entrega-turno',
  ]) {
    const request = new Request('https://example.test' + path, {
      headers: { 'X-Forwarded-For': '192.0.2.10', 'X-Real-IP': '192.0.2.10' },
    });
    const result = await access(request, ctx);
    assert.equal(result.status, 403);
    assert.match(result.headers.get('cache-control'), /no-store/);
  }
  env.HHR_NETWORK_MODE = 'audit';
  assert.equal((await access(new Request('https://example.test'), ctx)).status, 200);
  env.HHR_NETWORK_MODE = 'off';
  assert.equal((await access(new Request('https://example.test'), ctx)).status, 200);
});
