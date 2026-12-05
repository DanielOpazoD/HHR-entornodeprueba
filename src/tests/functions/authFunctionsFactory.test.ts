// @vitest-environment node
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-functions/v1', () => ({
  https: {
    onCall: (handler: (data: unknown, context: unknown) => unknown) => ({ run: handler }),
    HttpsError: class HttpsError extends Error {
      code: string;

      constructor(code: string, message: string) {
        super(message);
        this.code = code;
      }
    },
  },
  auth: {
    user: () => ({
      onCreate: (handler: (user: unknown) => unknown) => ({ run: handler }),
    }),
  },
}));

const require = createRequire(import.meta.url);
const { createAuthFunctions } = require('../../../functions/lib/auth/authFunctionsFactory.js');
const { createAuthHelpers } = require('../../../functions/lib/auth/authHelpersFactory.js');

describe('functions authFunctionsFactory', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects role mutation without admin access', async () => {
    const functionsApi = createAuthFunctions({
      auth: {
        getUserByEmail: vi.fn(),
        setCustomUserClaims: vi.fn(),
      },
      helpers: {
        normalizeEmail: (value: unknown) => String(value || '').toLowerCase(),
      },
    });

    await expect(
      functionsApi.setUserRoleSantiago.run({ data: {}, auth: null })
    ).rejects.toMatchObject({
      code: 'permission-denied',
    });
  });

  it('delegates user creation role assignment to helper', async () => {
    const assignRole = vi.fn().mockResolvedValue('admin');
    const functionsApi = createAuthFunctions({
      auth: {
        getUserByEmail: vi.fn(),
        setCustomUserClaims: vi.fn(),
      },
      helpers: {
        assignRole,
        normalizeEmail: (value: unknown) => String(value || '').toLowerCase(),
        resolveRoleForEmail: vi.fn(),
      },
    });

    await expect(
      functionsApi.onUserCreated.run({ uid: 'u1', email: 'user@example.com' })
    ).resolves.toBe('admin');
    expect(assignRole).toHaveBeenCalledWith({ uid: 'u1', email: 'user@example.com' });
  });

  it.each(['viewer', 'unauthorized', 'error'])(
    'does not mutate claims when current caller role is %s',
    async role => {
      const getUserByEmail = vi.fn();
      const setCustomUserClaims = vi.fn();
      const resolveRoleForEmail =
        role === 'error'
          ? vi.fn().mockRejectedValue(new Error('config unavailable'))
          : vi.fn().mockResolvedValue(role);
      const functionsApi = createAuthFunctions({
        auth: { getUserByEmail, setCustomUserClaims },
        helpers: { normalizeEmail: (value: string) => value.toLowerCase(), resolveRoleForEmail },
      });
      await expect(
        functionsApi.setUserRoleSantiago.run({
          data: { email: 'target@example.invalid', role: 'admin' },
          auth: { token: { email: 'revoked@example.invalid', role: 'admin' } },
        })
      ).rejects.toThrow();
      expect(resolveRoleForEmail).toHaveBeenCalledWith(
        'revoked@example.invalid',
        expect.objectContaining({
          auth: expect.objectContaining({
            token: expect.objectContaining({ email: 'revoked@example.invalid' }),
          }),
        })
      );
      expect(getUserByEmail).not.toHaveBeenCalled();
      expect(setCustomUserClaims).not.toHaveBeenCalled();
    }
  );

  it('allows a configured admin with an outdated claim and preserves unrelated target claims', async () => {
    const setCustomUserClaims = vi.fn().mockResolvedValue(undefined);
    const functionsApi = createAuthFunctions({
      auth: {
        getUserByEmail: vi.fn().mockResolvedValue({ uid: 'target' }),
        getUser: vi.fn().mockResolvedValue({ customClaims: { featureFlag: true } }),
        setCustomUserClaims,
      },
      helpers: {
        normalizeEmail: (value: string) => value.toLowerCase(),
        resolveRoleForEmail: vi.fn().mockResolvedValue('admin'),
        isIndividualAccessEnabled: vi.fn().mockResolvedValue(false),
      },
    });
    await expect(
      functionsApi.setUserRoleSantiago.run({
        data: { email: 'target@example.invalid', role: 'viewer' },
        auth: { token: { email: 'admin@example.invalid', role: 'viewer' } },
      })
    ).resolves.toMatchObject({ success: true });
    expect(setCustomUserClaims).toHaveBeenCalledWith('target', {
      featureFlag: true,
      role: 'viewer',
    });
  });

  it('syncs current user role claim from config/roles for the caller', async () => {
    const getUser = vi.fn().mockResolvedValue({ customClaims: { featureFlag: true } });
    const setCustomUserClaims = vi.fn().mockResolvedValue(undefined);
    const resolveRoleForEmail = vi.fn().mockResolvedValue('admin');
    const functionsApi = createAuthFunctions({
      auth: {
        getUserByEmail: vi.fn(),
        getUser,
        setCustomUserClaims,
      },
      helpers: {
        assignRole: vi.fn(),
        normalizeEmail: (value: unknown) => String(value || '').toLowerCase(),
        resolveRoleForEmail,
      },
    });

    const result = await functionsApi.syncCurrentUserRoleClaimSantiago.run({
      data: {},
      auth: {
        uid: 'u-sync',
        token: {
          email: 'admin@example.com',
        },
      },
    });

    expect(resolveRoleForEmail).toHaveBeenCalledWith(
      'admin@example.com',
      expect.objectContaining({ auth: expect.objectContaining({ uid: 'u-sync' }) })
    );
    expect(getUser).toHaveBeenCalledWith('u-sync');
    expect(setCustomUserClaims).toHaveBeenCalledWith('u-sync', {
      featureFlag: true,
      role: 'admin',
    });
    expect(result).toEqual({
      role: 'admin',
      synced: true,
    });
  });
  describe('when config/roles cannot be read', () => {
    const setCustomUserClaims = vi.fn();
    const context = {
      auth: {
        uid: 'google-doctor',
        token: {
          email: 'doctor@example.invalid',
          firebase: { sign_in_provider: 'google.com' },
        },
      },
    };
    const createFailingRolesApi = () => {
      const getUser = vi.fn().mockResolvedValue({ customClaims: { role: 'doctor_urgency' } });
      const auth = { getUser, setCustomUserClaims };
      const firestore = {
        collection: (name: string) => ({
          doc: () => ({
            get: async () => {
              if (name === 'config') throw new Error('Synthetic roles read unavailable');
              return { exists: false, data: () => ({}) };
            },
          }),
        }),
        doc: () => ({ get: async () => ({ exists: false, data: () => ({}) }) }),
      };
      return createAuthFunctions({ auth, helpers: createAuthHelpers({ auth, firestore }) });
    };

    beforeEach(() => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('answers checkUserRole with a failure the client cannot take for a denial', async () => {
      await expect(
        createFailingRolesApi().checkUserRoleSantiago.run({ data: {}, ...context })
      ).rejects.toMatchObject({
        code: 'internal',
      });
    });

    it('leaves the role claim of the session in place', async () => {
      await expect(
        createFailingRolesApi().syncCurrentUserRoleClaimSantiago.run({ data: {}, ...context })
      ).rejects.toMatchObject({ code: 'internal' });
      expect(setCustomUserClaims).not.toHaveBeenCalled();
    });
  });

  it('does not rewrite managed authorization versions through legacy claim synchronization', async () => {
    const setCustomUserClaims = vi.fn();
    const api = createAuthFunctions({
      auth: { setCustomUserClaims },
      helpers: {
        normalizeEmail: (value: string) => value,
        resolveRoleForEmail: vi.fn().mockResolvedValue('nurse_hospital'),
      },
    });
    await expect(
      api.syncCurrentUserRoleClaimSantiago.run({
        data: {},
        auth: { uid: 'hhrn_test', token: { email: 'hhrn_test@accounts.hhr.invalid' } },
      })
    ).resolves.toMatchObject({ role: 'nurse_hospital', synced: false });
    expect(setCustomUserClaims).not.toHaveBeenCalled();
  });

  it('denies legacy claim mutations after individual-only cutover', async () => {
    const setCustomUserClaims = vi.fn();
    const api = createAuthFunctions({
      auth: { setCustomUserClaims },
      helpers: {
        normalizeEmail: (value: string) => value,
        resolveRoleForEmail: vi.fn().mockResolvedValue('admin'),
        isIndividualAccessEnabled: vi.fn().mockResolvedValue(true),
      },
    });
    await expect(
      api.setUserRoleSantiago.run({
        data: { email: 'old@example.invalid', role: 'admin' },
        auth: { uid: 'admin', token: { email: 'admin@example.invalid' } },
      })
    ).rejects.toMatchObject({ code: 'permission-denied' });
    expect(setCustomUserClaims).not.toHaveBeenCalled();
  });

  it('executes checkUserRoleSantiago and syncCurrentUserRoleClaimSantiago with identical auth semantics', async () => {
    const getUser = vi.fn().mockResolvedValue({ customClaims: {} });
    const setCustomUserClaims = vi.fn().mockResolvedValue(undefined);
    const resolveRoleForEmail = vi.fn().mockResolvedValue('doctor_urgency');
    const api = createAuthFunctions({
      auth: { getUser, setCustomUserClaims },
      helpers: {
        normalizeEmail: (value: string) => value.toLowerCase(),
        resolveRoleForEmail,
      },
    });
    const request = {
      data: {},
      auth: { uid: 'doc-scl', token: { email: 'doctor@hospital.invalid' } },
    };

    await expect(api.checkUserRoleSantiago.run(request)).resolves.toEqual({
      role: 'doctor_urgency',
    });
    await expect(api.syncCurrentUserRoleClaimSantiago.run(request)).resolves.toEqual({
      role: 'doctor_urgency',
      synced: true,
    });
    expect(setCustomUserClaims).toHaveBeenCalledWith('doc-scl', { role: 'doctor_urgency' });
  });
});
