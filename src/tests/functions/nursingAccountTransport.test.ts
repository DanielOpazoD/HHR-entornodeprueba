import { once } from 'node:events';
import { createServer, get, type IncomingMessage, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const { verifyPassword } = require('../../../functions/lib/accounts/accountTransport.js');

const password = 'synthetic-secret-not-to-log';
const email = 'synthetic@accounts.hhr.invalid';
const input = { email, password, apiKey: 'synthetic-key' };

afterEach(() => vi.unstubAllEnvs());

describe('private credential transport', () => {
  let server: ReturnType<typeof createServer>;
  let origin: string;

  beforeEach(async () => {
    server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a loopback port');
    const host = `127.0.0.1:${address.port}`;
    vi.stubEnv('FIREBASE_AUTH_EMULATOR_HOST', host);
    origin = 'http://' + host;
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  function sendToken(req: IncomingMessage, res: ServerResponse) {
    req.resume();
    res.end(JSON.stringify({ idToken: 'synthetic-token', localId: 'forged-uid' }));
  }

  it('keeps the password connection available for the Admin SDK revocation lookup', async () => {
    const connected = vi.fn();
    server.on('connection', connected);
    server.on('request', sendToken);
    const auth = {
      verifyIdToken: vi.fn(async () => {
        // Use the same Node agent as the Admin SDK.
        await new Promise<void>((resolve, reject) => {
          get(origin + '/lookup', res => res.resume().on('end', resolve)).on('error', reject);
        });
        return { uid: 'correct', email };
      }),
    };
    await expect(verifyPassword({ auth, ...input })).resolves.toBe('correct');
    expect(auth.verifyIdToken).toHaveBeenCalledWith('synthetic-token', true);
    expect(connected).toHaveBeenCalledTimes(1);
  });

  it('only accepts a verified identity and conceals SDK failures', async () => {
    server.on('request', sendToken);
    const auth = { verifyIdToken: vi.fn().mockResolvedValue({ uid: 'correct', email }) };
    await expect(verifyPassword({ auth, ...input, returnVerifiedSession: true })).resolves.toEqual({
      uid: 'correct',
      token: { uid: 'correct', email },
      timings: { passwordRequestMs: expect.any(Number), revocationCheckMs: expect.any(Number) },
    });
    auth.verifyIdToken.mockResolvedValueOnce({ uid: 'other', email: 'other@accounts.hhr.invalid' });
    await expect(verifyPassword({ auth, ...input })).rejects.toMatchObject({
      code: 'permission-denied',
    });
    auth.verifyIdToken.mockRejectedValueOnce(new Error('revoked ' + password));
    await expect(verifyPassword({ auth, ...input })).rejects.not.toHaveProperty(
      'message',
      expect.stringContaining(password)
    );
  });

  it.each([
    [200, '{}'],
    [200, 'malformed'],
    [307, 'redirect'],
    [400, 'denied'],
  ] as const)(
    'rejects invalid responses (%i %s) without replaying passwords or exposing bodies',
    async (status, body) => {
      const auth = { verifyIdToken: vi.fn() };
      let calls = 0;
      server.on('request', (req, res) => {
        calls++;
        req.resume();
        res.writeHead(status, { Location: origin + '/redirect' });
        res.end(status === 200 ? body : JSON.stringify({ error: password }));
      });
      await expect(verifyPassword({ auth, ...input })).rejects.toMatchObject({
        code: 'permission-denied',
        message: expect.not.stringContaining(password),
      });
      expect(calls).toBe(1);
      expect(auth.verifyIdToken).not.toHaveBeenCalled();
    }
  );
});

it('refuses nonlocal emulator hosts before making a request', async () => {
  vi.stubEnv('FIREBASE_AUTH_EMULATOR_HOST', 'attacker.invalid:9099');
  const request = vi.spyOn(require('node:http'), 'request').mockImplementation(() => {
    throw new Error('unexpected request');
  });
  try {
    await expect(verifyPassword({ auth: {}, ...input })).rejects.toMatchObject({
      code: 'permission-denied',
    });
    expect(request).not.toHaveBeenCalled();
  } finally {
    request.mockRestore();
  }
});
