import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  signIn: vi.fn(),
  persistence: vi.fn(),
  callable: vi.fn(),
  clearRoles: vi.fn(),
  prepareRole: vi.fn(() => () => {}),
  getRole: vi.fn(),
  rememberRole: vi.fn(),
  clearConfirmation: vi.fn(),
  auth: { currentUser: null as object | null, app: { options: { apiKey: 'synthetic-key' } } },
}));
vi.mock('firebase/auth', () => ({
  browserSessionPersistence: 'session',
  setPersistence: mocks.persistence,
  signInWithEmailAndPassword: mocks.signIn,
}));
vi.mock('firebase/functions', () => ({ httpsCallable: () => mocks.callable }));
vi.mock('@/services/firebase-runtime/authRuntime', () => ({
  defaultAuthRuntime: {
    ready: Promise.resolve(),
    get auth() {
      return mocks.auth;
    },
  },
}));
vi.mock('@/services/firebase-runtime/functionsRuntime', () => ({
  defaultFunctionsRuntime: { getFunctions: async () => ({}) },
}));
vi.mock('@/services/auth/authRoleLookup', () => ({
  clearRecentAuthRoleLookups: mocks.clearRoles,
  clearConfirmedAuthRole: mocks.clearConfirmation,
  prepareCredentialSignInRole: mocks.prepareRole,
  getCredentialSignInRole: mocks.getRole,
  rememberConfirmedAuthRole: mocks.rememberRole,
}));
import { establishNursingSession } from '@/services/auth/nursingAccountService';
import { markSessionPersistenceConfigured } from '@/services/firebase-runtime/firebaseServiceBootstrap';
import { runSessionStorageTransition } from '@/services/session/sessionStorageTransition';
import { beginPendingLogout } from '@/services/auth/authLogoutState';
describe('individual login respects session replacement', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mocks.auth.currentUser = null;
    mocks.signIn.mockImplementation(async () => {
      const user = { uid: 'synthetic-user', displayName: 'Profesional de prueba' };
      mocks.auth.currentUser = user;
      return { user };
    });
  });
  it('does not sign in after another document admitted a different owner', async () => {
    mocks.callable.mockImplementation(async () => {
      localStorage.setItem('hhr_session_generation_v1', 'new-owner-generation');
      return { data: { credentialEmail: 'synthetic@accounts.hhr.invalid' } };
    });
    await expect(
      establishNursingSession('signInWithRut', { password: 'synthetic-password' })
    ).rejects.toThrow();
    expect(mocks.signIn).not.toHaveBeenCalled();
    expect(mocks.clearRoles).not.toHaveBeenCalled();
  });
  it('ignores a cancelled form even when the backend finishes successfully', async () => {
    mocks.callable.mockResolvedValue({
      data: { credentialEmail: 'synthetic@accounts.hhr.invalid' },
    });
    await expect(
      establishNursingSession(
        'activateNursingAccount',
        { password: 'synthetic-password' },
        () => false
      )
    ).rejects.toThrow();
    expect(mocks.signIn).not.toHaveBeenCalled();
    expect(mocks.clearRoles).not.toHaveBeenCalled();
  });
  it('does not invalidate the replacement owner while waiting for the session transition lock', async () => {
    let release: () => void = () => undefined;
    const blocked = new Promise<void>(resolve => {
      release = resolve;
    });
    const lock = runSessionStorageTransition(() => blocked);
    mocks.callable.mockResolvedValue({
      data: { credentialEmail: 'synthetic@accounts.hhr.invalid' },
    });
    const login = establishNursingSession('signInWithRut', { password: 'synthetic-password' });
    await vi.waitFor(() => expect(mocks.callable).toHaveBeenCalledTimes(1));
    expect(mocks.clearRoles).not.toHaveBeenCalled();
    localStorage.setItem('hhr_session_generation_v1', 'replacement-owner');
    release();
    await lock;
    await expect(login).rejects.toThrow('La sesión cambió');
    expect(mocks.clearRoles).not.toHaveBeenCalled();
    expect(mocks.persistence).not.toHaveBeenCalled();
    expect(mocks.signIn).not.toHaveBeenCalled();
  });
  it('waits for a logout of this tab to finish before verifying the new credentials', async () => {
    const finishLogout = beginPendingLogout();
    mocks.callable.mockResolvedValue({
      data: { credentialEmail: 'synthetic@accounts.hhr.invalid' },
    });
    const login = establishNursingSession('signInWithRut', { password: 'synthetic-password' });
    await new Promise(resolve => setTimeout(resolve, 20));
    // The leaving session's token (revoked after a password change) must not be sent.
    expect(mocks.callable).not.toHaveBeenCalled();

    finishLogout();
    await login;
    expect(mocks.callable).toHaveBeenCalledTimes(1);
    expect(mocks.signIn).toHaveBeenCalledTimes(1);
  });

  it('uses session persistence and Firebase password sign-in after private verification', async () => {
    mocks.callable.mockResolvedValue({
      data: { credentialEmail: 'synthetic@accounts.hhr.invalid' },
    });
    await establishNursingSession('signInWithRut', { password: 'synthetic-password' });
    expect(mocks.clearRoles).toHaveBeenCalledTimes(1);
    expect(mocks.clearRoles.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.persistence.mock.invocationCallOrder[0]
    );
    expect(mocks.persistence).toHaveBeenCalledWith(mocks.auth, 'session');
    expect(mocks.signIn).toHaveBeenCalledWith(
      mocks.auth,
      'synthetic@accounts.hhr.invalid',
      'synthetic-password'
    );
  });
  it('does not sign in or replace an existing session after registration', async () => {
    mocks.callable.mockResolvedValue({ data: { awaitingApproval: true } });
    await expect(establishNursingSession('activateNursingAccount', {})).resolves.toEqual({
      awaitingApproval: true,
    });
    expect(mocks.persistence).not.toHaveBeenCalled();
    expect(mocks.signIn).not.toHaveBeenCalled();
    expect(mocks.clearRoles).not.toHaveBeenCalled();
  });
  it('returns setup without persistence, session replacement or Firebase sign-in', async () => {
    mocks.callable.mockResolvedValue({ data: { requiresSetup: true, activationToken: 'fake' } });
    await expect(
      establishNursingSession('signInWithRut', { password: '11111111' })
    ).resolves.toEqual({ requiresSetup: true, activationToken: 'fake' });
    expect(mocks.persistence).not.toHaveBeenCalled();
    expect(mocks.signIn).not.toHaveBeenCalled();
    expect(mocks.clearRoles).not.toHaveBeenCalled();
  });

  it('skips redundant setPersistence when auth was already initialized with session persistence', async () => {
    const preconfiguredAuth = {
      currentUser: null as object | null,
      app: { options: { apiKey: 'synthetic-key' } },
    };
    const originalAuth = mocks.auth;
    mocks.auth = preconfiguredAuth;
    markSessionPersistenceConfigured(preconfiguredAuth as unknown as import('firebase/auth').Auth);
    mocks.callable.mockResolvedValue({
      data: { credentialEmail: 'synthetic@accounts.hhr.invalid' },
    });

    try {
      await establishNursingSession('signInWithRut', { password: 'synthetic-password' });
      expect(mocks.persistence).not.toHaveBeenCalled();
      expect(mocks.signIn).toHaveBeenCalledTimes(1);
    } finally {
      mocks.auth = originalAuth;
    }
  });

  it('releases the session storage transition lock before awaiting rememberConfirmedAuthRole', async () => {
    mocks.callable.mockResolvedValue({
      data: {
        credentialEmail: 'synthetic@accounts.hhr.invalid',
        uid: 'synthetic-user',
        role: 'admin',
      },
    });
    mocks.getRole.mockReturnValue('admin');
    let releaseRemember!: () => void;
    let lockEnteredWhileRememberPending = false;
    mocks.rememberRole.mockImplementation(
      () =>
        new Promise<void>(resolve => {
          releaseRemember = resolve;
        })
    );

    const pending = establishNursingSession('signInWithRut', { password: 'synthetic-password' });
    await vi.waitFor(() => expect(mocks.rememberRole).toHaveBeenCalledTimes(1));

    await runSessionStorageTransition(async () => {
      lockEnteredWhileRememberPending = true;
    });
    expect(lockEnteredWhileRememberPending).toBe(true);

    releaseRemember();
    await pending;
  });
});
