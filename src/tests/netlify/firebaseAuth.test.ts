// @vitest-environment node
import { createProviderError, credentialMarkers } from './providerErrorFixture';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSign, generateKeyPairSync } from 'node:crypto';
import { restoreConsole, suppressConsole } from '@/tests/utils/consoleTestUtils';

const docMock = vi.fn();
const getDocMock = vi.fn();
vi.mock('firebase/firestore', () => ({
  doc: (...args: unknown[]) => docMock(...args),
  getDoc: (...args: unknown[]) => getDocMock(...args),
}));

import {
  authorizeRoleRequest,
  DEFAULT_ROLE_CACHE_TTL_MS,
  extractBearerToken,
  resetFirebaseSigningKeyCacheForTests,
  resetRoleResolutionCacheForTests,
  resolveRoleForEmail,
  verifyFirebaseIdToken,
} from '../../../netlify/functions/lib/firebase-auth';

const base64UrlEncode = (value: string | Buffer) =>
  Buffer.from(value).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');

describe('firebase-auth netlify helper', () => {
  it('redacts canonical lookup errors before logging and propagating to HTTP callers', async () => {
    const logs = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await expect(
        resolveRoleForEmail({} as never, 'synthetic@example.test', {
          bearerToken: 'synthetic',
          throwOnLookupError: true,
          fetchImpl: vi.fn().mockRejectedValue(createProviderError()),
        })
      ).rejects.toThrow('HTTP 503');
      let message = '';
      try {
        await resolveRoleForEmail({} as never, 'synthetic@example.test', {
          bearerToken: 'synthetic',
          throwOnLookupError: true,
          fetchImpl: vi.fn().mockRejectedValue(createProviderError()),
        });
      } catch (error) {
        message = String(error);
      }
      const outputs =
        message +
        logs.mock.calls.map(call => call.map(String).join(' ')).join(' ') +
        JSON.stringify(logs.mock.calls);
      for (const marker of credentialMarkers) expect(outputs).not.toContain(marker);
    } finally {
      logs.mockRestore();
    }
  });
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;
  const fixedNow = new Date('2026-03-26T12:00:00.000Z');
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(fixedNow);
    resetFirebaseSigningKeyCacheForTests();
    process.env = {
      ...originalEnv,
      VITE_FIREBASE_PROJECT_ID: 'hhr-pruebas',
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        'test-kid': publicKey.export({ type: 'pkcs1', format: 'pem' }).toString(),
      }),
      headers: new Headers({
        'cache-control': 'public, max-age=3600, must-revalidate, no-transform',
      }),
    }) as typeof fetch;

    docMock.mockReturnValue({ id: 'config-roles-ref' });
    getDocMock.mockResolvedValue({
      exists: () => true,
      data: () => ({
        'doctor@hospital.cl': 'doctor_urgency',
      }),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env = originalEnv;
    global.fetch = originalFetch;
  });

  const createToken = (payloadOverrides: Record<string, unknown> = {}) => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const header = base64UrlEncode(
      JSON.stringify({
        alg: 'RS256',
        kid: 'test-kid',
        typ: 'JWT',
      })
    );
    const payload = base64UrlEncode(
      JSON.stringify({
        aud: 'hhr-pruebas',
        iss: 'https://securetoken.google.com/hhr-pruebas',
        sub: 'uid-123',
        email: 'doctor@hospital.cl',
        iat: nowSeconds - 60,
        exp: nowSeconds + 3600,
        ...payloadOverrides,
      })
    );
    const signingInput = `${header}.${payload}`;
    const signer = createSign('RSA-SHA256');
    signer.update(signingInput);
    signer.end();
    const signature = signer.sign(privateKey);

    return `${signingInput}.${base64UrlEncode(signature)}`;
  };

  const mockCanonicalRoleLookup = (role: string, status = 200) => {
    vi.mocked(global.fetch)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          'test-kid': publicKey.export({ type: 'pkcs1', format: 'pem' }).toString(),
        }),
        headers: new Headers({
          'cache-control': 'public, max-age=3600, must-revalidate, no-transform',
        }),
      } as Response)
      .mockResolvedValueOnce({
        ok: status >= 200 && status < 300,
        status,
        json: async () => ({ result: { role } }),
        headers: new Headers(),
      } as Response);
  };

  it('extracts bearer tokens from the authorization header', () => {
    expect(extractBearerToken('Bearer abc.123')).toBe('abc.123');
    expect(() => extractBearerToken(undefined)).toThrow('Missing Authorization bearer token');
    expect(() => extractBearerToken('Basic abc.123')).toThrow(
      'Authorization header must use Bearer token'
    );
  });

  it('verifies Firebase ID tokens against project, issuer and signature', async () => {
    const payload = await verifyFirebaseIdToken(createToken());

    expect(payload.sub).toBe('uid-123');
    expect(payload.email).toBe('doctor@hospital.cl');
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('rejects tokens signed for another Firebase project', async () => {
    await expect(
      verifyFirebaseIdToken(
        createToken({
          aud: 'other-project',
          iss: 'https://securetoken.google.com/other-project',
        })
      )
    ).rejects.toThrow('Invalid Firebase token audience');
  });

  it('rejects expired Firebase ID tokens', async () => {
    await expect(
      verifyFirebaseIdToken(
        createToken({
          iat: Math.floor(Date.now() / 1000) - 7200,
          exp: Math.floor(Date.now() / 1000) - 3600,
        })
      )
    ).rejects.toThrow('Expired Firebase token');
  });

  it('rejects tokens with an unexpected issuer', async () => {
    await expect(
      verifyFirebaseIdToken(
        createToken({
          iss: 'https://securetoken.google.com/otro-proyecto',
        })
      )
    ).rejects.toThrow('Invalid Firebase token issuer');
  });

  it('authorizes allowed roles resolved from config/roles', async () => {
    mockCanonicalRoleLookup('doctor_urgency');

    const result = await authorizeRoleRequest(
      { kind: 'firestore' } as never,
      `Bearer ${createToken()}`,
      new Set(['doctor_urgency'])
    );

    expect(result).toEqual(
      expect.objectContaining({
        email: 'doctor@hospital.cl',
        role: 'doctor_urgency',
      })
    );
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(vi.mocked(global.fetch).mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect(vi.mocked(global.fetch).mock.calls[1]?.[0]).toBe(
      'https://southamerica-west1-hhr-pruebas.cloudfunctions.net/checkUserRoleSantiago'
    );
    expect(vi.mocked(global.fetch).mock.calls[1]?.[1]).toEqual(
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it('falls back to us-central1 checkUserRole when Santiago fails transiently and respects FIREBASE_FUNCTIONS_REGION override', async () => {
    vi.mocked(global.fetch)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          'test-kid': publicKey.export({ type: 'pkcs1', format: 'pem' }).toString(),
        }),
        headers: new Headers({ 'cache-control': 'public, max-age=3600' }),
      } as Response)
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        json: async () => ({ error: { message: 'santiago unavailable' } }),
        headers: new Headers(),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ result: { role: 'doctor_urgency' } }),
        headers: new Headers(),
      } as Response);

    const fallbackResult = await authorizeRoleRequest(
      { kind: 'firestore' } as never,
      `Bearer ${createToken()}`,
      new Set(['doctor_urgency'])
    );
    expect(fallbackResult.role).toBe('doctor_urgency');
    expect(vi.mocked(global.fetch).mock.calls[1]?.[0]).toBe(
      'https://southamerica-west1-hhr-pruebas.cloudfunctions.net/checkUserRoleSantiago'
    );
    expect(vi.mocked(global.fetch).mock.calls[2]?.[0]).toBe(
      'https://us-central1-hhr-pruebas.cloudfunctions.net/checkUserRole'
    );

    process.env.FIREBASE_FUNCTIONS_REGION = 'us-central1';
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ result: { role: 'admin' } }),
      headers: new Headers(),
    } as Response);
    const explicitUsResult = await authorizeRoleRequest(
      { kind: 'firestore' } as never,
      `Bearer ${createToken({ iat: Math.floor(Date.now() / 1000) - 1 })}`,
      new Set(['admin']),
      { bypassRoleCache: true }
    );
    expect(explicitUsResult.role).toBe('admin');
    expect(vi.mocked(global.fetch).mock.calls[3]?.[0]).toBe(
      'https://us-central1-hhr-pruebas.cloudfunctions.net/checkUserRole'
    );
  });

  it('forwards custom fetchImpl to both signing-key lookup and canonical role lookup', async () => {
    const customFetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          'test-kid': publicKey.export({ type: 'pkcs1', format: 'pem' }).toString(),
        }),
        headers: new Headers({ 'cache-control': 'public, max-age=3600' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ result: { role: 'admin' } }),
        headers: new Headers(),
      }) as unknown as typeof fetch;

    const result = await authorizeRoleRequest(
      { kind: 'firestore' } as never,
      `Bearer ${createToken()}`,
      new Set(['admin']),
      { fetchImpl: customFetch }
    );

    expect(result.role).toBe('admin');
    expect(customFetch).toHaveBeenCalledTimes(2);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('resolves canonical viewer role without normalizing retired legacy aliases', async () => {
    getDocMock.mockResolvedValue({
      exists: () => true,
      data: () => ({
        'viewer@hospital.cl': 'viewer',
        'legacy@hospital.cl': 'viewer_census',
      }),
    });

    await expect(
      resolveRoleForEmail({ kind: 'firestore' } as never, 'viewer@hospital.cl')
    ).resolves.toBe('viewer');
    await expect(
      resolveRoleForEmail({ kind: 'firestore' } as never, 'legacy@hospital.cl')
    ).resolves.toBe('viewer_census');
  });

  it('rejects authenticated users with roles outside the allowed set', async () => {
    mockCanonicalRoleLookup('doctor_urgency');

    await expect(
      authorizeRoleRequest(
        { kind: 'firestore' } as never,
        `Bearer ${createToken()}`,
        new Set(['admin'])
      )
    ).rejects.toThrow("Access denied for role 'doctor_urgency'");
  });

  it('does not degrade shell-authorized admins to unauthorized inside netlify auth', async () => {
    mockCanonicalRoleLookup('admin');

    await expect(
      authorizeRoleRequest(
        { kind: 'firestore' } as never,
        `Bearer ${createToken({ email: 'daniel.opazo@hospitalhangaroa.cl' })}`,
        new Set(['admin', 'viewer'])
      )
    ).resolves.toEqual(
      expect.objectContaining({
        email: 'daniel.opazo@hospitalhangaroa.cl',
        role: 'admin',
      })
    );
  });

  it('throws when the canonical callable role lookup is unavailable', async () => {
    const consoleSpies = suppressConsole(['warn']);
    vi.mocked(global.fetch)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          'test-kid': publicKey.export({ type: 'pkcs1', format: 'pem' }).toString(),
        }),
        headers: new Headers({
          'cache-control': 'public, max-age=3600, must-revalidate, no-transform',
        }),
      } as Response)
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({
          error: { message: 'santiago backend down' },
        }),
        headers: new Headers(),
      } as Response)
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({
          error: { message: 'canonical backend down' },
        }),
        headers: new Headers(),
      } as Response);

    try {
      await expect(
        authorizeRoleRequest(
          { kind: 'firestore' } as never,
          `Bearer ${createToken()}`,
          new Set(['doctor_urgency'])
        )
      ).rejects.toThrow('canonical backend down');
    } finally {
      restoreConsole(consoleSpies);
    }
  });

  it('coalesces concurrent canonical role lookups for the same token (single-flight)', async () => {
    let resolveLookup!: (value: Response) => void;
    const pendingRoleResponse = new Promise<Response>(resolve => {
      resolveLookup = resolve;
    });
    vi.mocked(global.fetch)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          'test-kid': publicKey.export({ type: 'pkcs1', format: 'pem' }).toString(),
        }),
        headers: new Headers({ 'cache-control': 'public, max-age=3600' }),
      } as Response)
      .mockReturnValueOnce(pendingRoleResponse);

    const token = createToken();
    const first = authorizeRoleRequest(
      { kind: 'firestore' } as never,
      `Bearer ${token}`,
      new Set(['doctor_urgency'])
    );
    const second = authorizeRoleRequest(
      { kind: 'firestore' } as never,
      `Bearer ${token}`,
      new Set(['doctor_urgency'])
    );

    resolveLookup({
      ok: true,
      status: 200,
      json: async () => ({ result: { role: 'doctor_urgency' } }),
      headers: new Headers(),
    } as Response);

    const [r1, r2] = await Promise.all([first, second]);
    expect(r1.role).toBe('doctor_urgency');
    expect(r2.role).toBe('doctor_urgency');
    // 1 signing-keys fetch + 1 shared checkUserRole fetch
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it('caches positive roles within bounded TTL, misses on TTL expiry or token rotation, and respects bypassRoleCache', async () => {
    const nowMs = Date.now();
    const baseToken = createToken({ iat: Math.floor(nowMs / 1000) - 5 });
    const rotatedToken = createToken({ iat: Math.floor(nowMs / 1000) - 2 });

    vi.mocked(global.fetch)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          'test-kid': publicKey.export({ type: 'pkcs1', format: 'pem' }).toString(),
        }),
        headers: new Headers({ 'cache-control': 'public, max-age=3600' }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ result: { role: 'doctor_urgency' } }),
        headers: new Headers(),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ result: { role: 'doctor_urgency' } }),
        headers: new Headers(),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ result: { role: 'doctor_urgency' } }),
        headers: new Headers(),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ result: { role: 'doctor_urgency' } }),
        headers: new Headers(),
      } as Response);

    // 1st call populates cache
    await authorizeRoleRequest(
      { kind: 'firestore' } as never,
      `Bearer ${baseToken}`,
      new Set(['doctor_urgency']),
      { nowMs }
    );
    expect(global.fetch).toHaveBeenCalledTimes(2);

    // 2nd call within TTL hits cache (no extra fetch)
    await authorizeRoleRequest(
      { kind: 'firestore' } as never,
      `Bearer ${baseToken}`,
      new Set(['doctor_urgency']),
      { nowMs: nowMs + DEFAULT_ROLE_CACHE_TTL_MS - 1_000 }
    );
    expect(global.fetch).toHaveBeenCalledTimes(2);

    // bypassRoleCache forces fresh lookup even within TTL
    await authorizeRoleRequest(
      { kind: 'firestore' } as never,
      `Bearer ${baseToken}`,
      new Set(['doctor_urgency']),
      { nowMs: nowMs + 1_000, bypassRoleCache: true }
    );
    expect(global.fetch).toHaveBeenCalledTimes(3);

    // Rotated token (new iat / signature) must miss cache immediately
    await authorizeRoleRequest(
      { kind: 'firestore' } as never,
      `Bearer ${rotatedToken}`,
      new Set(['doctor_urgency']),
      { nowMs: nowMs + 1_000 }
    );
    expect(global.fetch).toHaveBeenCalledTimes(4);

    // After TTL expires, baseToken misses cache
    await authorizeRoleRequest(
      { kind: 'firestore' } as never,
      `Bearer ${baseToken}`,
      new Set(['doctor_urgency']),
      { nowMs: nowMs + DEFAULT_ROLE_CACHE_TTL_MS + 1_000 }
    );
    expect(global.fetch).toHaveBeenCalledTimes(5);
  });

  it('never caches unauthorized responses or clamps password session cache past the 12h window', async () => {
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    const unauthorizedToken = createToken({ iat: nowSec - 10 });
    const expiringPasswordToken = createToken({
      iat: nowSec - 10,
      auth_time: nowSec - 43_195, // 5 seconds remaining in 12h nursing window
      firebase: { sign_in_provider: 'password' },
    });

    vi.mocked(global.fetch)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          'test-kid': publicKey.export({ type: 'pkcs1', format: 'pem' }).toString(),
        }),
        headers: new Headers({ 'cache-control': 'public, max-age=3600' }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ result: { role: 'unauthorized' } }),
        headers: new Headers(),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ result: { role: 'doctor_urgency' } }),
        headers: new Headers(),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ result: { role: 'nurse_hospital' } }),
        headers: new Headers(),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ result: { role: 'unauthorized' } }),
        headers: new Headers(),
      } as Response);

    // Unauthorized is rejected and NOT cached
    await expect(
      authorizeRoleRequest(
        { kind: 'firestore' } as never,
        `Bearer ${unauthorizedToken}`,
        new Set(['doctor_urgency']),
        { nowMs }
      )
    ).rejects.toThrow("Access denied for role 'unauthorized'");

    // Newly granted role succeeds immediately without waiting for TTL
    const granted = await authorizeRoleRequest(
      { kind: 'firestore' } as never,
      `Bearer ${unauthorizedToken}`,
      new Set(['doctor_urgency']),
      { nowMs: nowMs + 500 }
    );
    expect(granted.role).toBe('doctor_urgency');

    // Password account with 5s left in 12h window is clamped to 5s (not 20s)
    const activeNurse = await authorizeRoleRequest(
      { kind: 'firestore' } as never,
      `Bearer ${expiringPasswordToken}`,
      new Set(['nurse_hospital']),
      { nowMs }
    );
    expect(activeNurse.role).toBe('nurse_hospital');

    await expect(
      authorizeRoleRequest(
        { kind: 'firestore' } as never,
        `Bearer ${expiringPasswordToken}`,
        new Set(['nurse_hospital']),
        { nowMs: nowMs + 6_000 }
      )
    ).rejects.toThrow("Access denied for role 'unauthorized'");

    resetRoleResolutionCacheForTests();
  });
});
