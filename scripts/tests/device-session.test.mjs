import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guardEndpoint, hasDeviceSession } from '../../functions/lib/auth/deviceSession.js';

const token = { uid: 'one', auth_time: 50 };
const policy = {
  deviceMode: 'enforce',
  deviceSessions: { one: { authTime: 50, expiresAt: 100 } },
};

test('requires an unexpired grant for the exact sign-in', () => {
  assert.equal(hasDeviceSession(policy, token, 99), true);
  assert.equal(hasDeviceSession(policy, token, 100), false);
  assert.equal(hasDeviceSession(policy, { ...token, auth_time: 51 }, 99), false);
  assert.equal(hasDeviceSession(policy, { ...token, uid: 'two' }, 99), false);
  assert.equal(hasDeviceSession({ ...policy, deviceMode: 'invalid' }, token, 99), false);
});

test('protects HTTPS and callable exports, including revocation and failed policy reads', async () => {
  let active = true;
  let calls = 0;
  const services = {
    auth: {
      verifyIdToken: async (value, checkRevoked) => {
        assert.equal(checkRevoked, true);
        if (value !== 'valid') throw new Error();
        return token;
      },
    },
    firestore: {
      doc: () => ({
        get: async () => {
          if (active === null) throw new Error();
          return {
            data: () => ({
              deviceMode: 'enforce',
              deviceSessions: active
                ? { one: { authTime: 50, expiresAt: Date.now() + 60000 } }
                : {},
            }),
          };
        },
      }),
    },
  };
  const response = {
    setHeader() {},
    status(code) {
      assert.equal(code, 403);
      return this;
    },
    json() {},
  };
  const request = { method: 'POST', headers: { authorization: 'Bearer valid' } };
  for (const trigger of ['httpsTrigger', 'callableTrigger']) {
    active = true;
    const handler = Object.assign(
      () => {
        calls += 1;
      },
      { __endpoint: { [trigger]: {} } }
    );
    const endpoint = guardEndpoint('clinical', handler, services);
    assert.equal(endpoint.__endpoint, handler.__endpoint);
    const before = calls;
    await endpoint(request, response);
    await endpoint({ ...request, headers: {} }, response);
    await endpoint({ ...request, headers: { authorization: 'Bearer invalid' } }, response);
    active = false;
    await endpoint(request, response);
    active = null;
    await endpoint(request, response);
    assert.equal(calls, before + 1);
  }
});

test('missing or OFF policy preserves the original HTTP handler and its own access checks', async () => {
  for (const value of [undefined, { enabled: true }, { deviceMode: 'off', deviceSessions: {} }]) {
    for (const trigger of ['httpsTrigger', 'callableTrigger']) {
      const handler = Object.assign(
        req => (req.headers.authorization === 'Bearer valid' ? 200 : 401),
        { __endpoint: { [trigger]: {} } }
      );
      const wrapped = guardEndpoint('clinical', handler, {
        firestore: { doc: () => ({ get: async () => ({ data: () => value }) }) },
        auth: { verifyIdToken: () => assert.fail('OFF must not request a new token') },
      });
      assert.equal(await wrapped({ method: 'POST', headers: {} }), 401);
      assert.equal(
        await wrapped({ method: 'POST', headers: { authorization: 'Bearer valid' } }),
        200
      );
    }
  }
});
