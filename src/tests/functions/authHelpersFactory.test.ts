import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const { createAuthHelpers } = require('../../../functions/lib/auth/authHelpersFactory.js');

const createFirebaseServicesStub = (options: {
  dynamicRoles?: Record<string, string>;
  rolesReadError?: Error;
}) => {
  const dynamicRoles = options.dynamicRoles ?? null;

  return {
    firestore: {
      collection: (name: string) => ({
        doc: (id: string) => ({
          get: async () => {
            if (name === 'config' && id === 'roles') {
              if (options.rolesReadError) throw options.rolesReadError;
              return {
                exists: !!dynamicRoles,
                data: () => dynamicRoles ?? {},
              };
            }
            return { exists: false, data: () => ({}) };
          },
        }),
      }),
    },
    auth: {
      setCustomUserClaims: vi.fn().mockResolvedValue(undefined),
    },
  };
};

describe('functions authHelpersFactory', () => {
  it('resolves dynamic roles from config/roles without mutating the source document', async () => {
    const services = createFirebaseServicesStub({
      dynamicRoles: { 'custom@example.com': 'viewer' },
    });
    const helpers = createAuthHelpers(services);

    await expect(helpers.resolveRoleForEmail('custom@example.com')).resolves.toBe('viewer');
  });

  it('treats doctor_specialist as valid general login access in callable helpers', async () => {
    const services = createFirebaseServicesStub({
      dynamicRoles: { 'specialist@example.com': 'doctor_specialist' },
    });
    const helpers = createAuthHelpers(services);

    await expect(
      helpers.hasCallableClinicalAccess({
        auth: {
          token: {
            email: 'specialist@example.com',
          },
        },
      })
    ).resolves.toBe(true);
  });

  it('does not normalize retired viewer_census alias or grant callable clinical access', async () => {
    const services = createFirebaseServicesStub({
      dynamicRoles: { 'shared@example.com': 'viewer_census' },
    });
    const helpers = createAuthHelpers(services);

    await expect(helpers.resolveRoleForEmail('shared@example.com')).resolves.toBe('viewer_census');
    await expect(
      helpers.hasCallableClinicalAccess({
        auth: {
          token: {
            email: 'shared@example.com',
          },
        },
      })
    ).resolves.toBe(false);
  });

  describe('when config/roles cannot be read', () => {
    const rolesReadError = new Error('Synthetic roles read unavailable');
    const callerToken = { auth: { token: { email: 'doctor@example.com' } } };

    beforeEach(() => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('reports the failed read instead of a denial', async () => {
      const helpers = createAuthHelpers(createFirebaseServicesStub({ rolesReadError }));

      await expect(helpers.resolveRoleForEmail('doctor@example.com')).rejects.toBe(rolesReadError);
      await expect(helpers.hasCallableClinicalAccess(callerToken)).rejects.toBe(rolesReadError);
    });
  });

  it.each([
    ['the roles document does not exist', undefined],
    ['the roles document does not list the email', { 'other@example.com': 'admin' }],
    ['the listed role is blank', { 'doctor@example.com': '  ' }],
  ])('denies when %s', async (_case, dynamicRoles) => {
    const services = createFirebaseServicesStub({ dynamicRoles });
    const helpers = createAuthHelpers(services);

    await expect(helpers.resolveRoleForEmail('doctor@example.com')).resolves.toBe('unauthorized');
    await expect(
      helpers.hasCallableClinicalAccess({ auth: { token: { email: 'doctor@example.com' } } })
    ).resolves.toBe(false);
  });

  it('fetches account access, individual policy and config/roles in parallel for Google callers', async () => {
    let activeReads = 0;
    let maxConcurrentReads = 0;
    const readDoc = async (exists: boolean, data: Record<string, unknown>) => {
      activeReads += 1;
      maxConcurrentReads = Math.max(maxConcurrentReads, activeReads);
      await new Promise(resolve => setTimeout(resolve, 10));
      activeReads -= 1;
      return { exists, data: () => data };
    };
    const firestore = {
      doc: (path: string) => ({
        get: () =>
          path === 'config/individualAccounts'
            ? readDoc(true, { enabled: false })
            : readDoc(false, {}),
      }),
      collection: (name: string) => ({
        doc: (id: string) => ({
          get: () =>
            name === 'config' && id === 'roles'
              ? readDoc(true, { 'doctor@example.com': 'admin' })
              : readDoc(false, {}),
        }),
      }),
    };
    const helpers = createAuthHelpers({ firestore });

    await expect(
      helpers.resolveRoleForEmail('doctor@example.com', {
        auth: {
          uid: 'google-uid-1',
          token: { email: 'doctor@example.com', firebase: { sign_in_provider: 'google.com' } },
        },
      })
    ).resolves.toBe('admin');
    expect(maxConcurrentReads).toBe(3);
  });

  it('reads only hhr_account_access for individual RUT callers without reading legacy policies', async () => {
    const readPaths: string[] = [];
    const firestore = {
      doc: (path: string) => ({
        get: async () => {
          readPaths.push(path);
          return { exists: false, data: () => ({}) };
        },
      }),
      collection: (name: string) => ({
        doc: (id: string) => ({
          get: async () => {
            readPaths.push(`${name}/${id}`);
            if (name === 'hhr_account_access' && id === 'hhrn_123') {
              return {
                exists: true,
                data: () => ({ status: 'active', version: 1, role: 'nurse_hospital' }),
              };
            }
            return { exists: false, data: () => ({}) };
          },
        }),
      }),
    };
    const helpers = createAuthHelpers({ firestore });

    await expect(
      helpers.resolveRoleForEmail('hhrn_123@accounts.hhr.invalid', {
        auth: {
          uid: 'hhrn_123',
          token: {
            email: 'hhrn_123@accounts.hhr.invalid',
            hhrAccountVersion: 1,
            auth_time: Math.floor(Date.now() / 1000),
            firebase: { sign_in_provider: 'password' },
          },
        },
      })
    ).resolves.toBe('nurse_hospital');
    expect(readPaths).toEqual(['hhr_account_access/hhrn_123']);
  });

  it('caches config/roles within TTL, refreshes after expiry, and honors bypassRolesCache', async () => {
    let clock = 1_000;
    let roleReads = 0;
    let roleValue = 'doctor_urgency';
    const firestore = {
      collection: (name: string) => ({
        doc: (id: string) => ({
          get: async () => {
            if (name === 'config' && id === 'roles') {
              roleReads += 1;
              const capturedRole = roleValue;
              return { exists: true, data: () => ({ 'doc@example.com': capturedRole }) };
            }
            return { exists: false, data: () => ({}) };
          },
        }),
      }),
    };
    const helpers = createAuthHelpers({ firestore, rolesCacheTtlMs: 20_000, now: () => clock });

    await expect(helpers.resolveRoleForEmail('doc@example.com')).resolves.toBe('doctor_urgency');
    expect(roleReads).toBe(1);

    // Role mutation in Firestore stays hidden within TTL on normal calls.
    roleValue = 'admin';
    clock += 10_000;
    await expect(helpers.resolveRoleForEmail('doc@example.com')).resolves.toBe('doctor_urgency');
    expect(roleReads).toBe(1);

    // Explicit bypass (login / role mutations / DICOM renewal) reads fresh immediately and updates cache.
    await expect(
      helpers.resolveRoleForEmail('doc@example.com', undefined, { bypassRolesCache: true })
    ).resolves.toBe('admin');
    expect(roleReads).toBe(2);

    // Subsequent normal call sees refreshed role and stays cached even if Firestore changes again.
    roleValue = 'nurse_hospital';
    await expect(helpers.resolveRoleForEmail('doc@example.com')).resolves.toBe('admin');
    expect(roleReads).toBe(2);

    // After TTL expires, normal call reads fresh from Firestore.
    clock += 25_000;
    await expect(helpers.resolveRoleForEmail('doc@example.com')).resolves.toBe('nurse_hospital');
    expect(roleReads).toBe(3);
  });
});
