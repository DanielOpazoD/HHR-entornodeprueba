import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as firebaseAuth from 'firebase/auth';
import type { AuthRuntime } from '@/services/firebase-runtime/authRuntime';
import type { AuthUser } from '@/types/authRoleTypes';
import * as authAccessResolution from '@/services/auth/authAccessResolution';
import * as authBootstrapState from '@/services/auth/authBootstrapState';
import * as authE2ERuntime from '@/services/auth/authE2ERuntime';
import * as authPolicy from '@/services/auth/authPolicy';
import * as authRedirectSupportController from '@/services/auth/authRedirectSupportController';
import * as censusStartupPerf from '@/shared/runtime/censusStartupPerf';
import { createCensusPerfModel } from '@/shared/runtime/censusPerfModel';

import { signInWithGoogle } from '@/services/auth/authGoogleFlow';
import {
  handleSignInRedirectResult,
  hasActiveFirebaseSession,
  signInWithGoogleRedirect,
} from '@/services/auth/authFallback';

vi.mock('firebase/auth', () => ({
  browserPopupRedirectResolver: { type: 'POPUP_REDIRECT_RESOLVER' },
  signInWithPopup: vi.fn(),
  signInWithCredential: vi.fn(),
  signOut: vi.fn(),
  signInWithRedirect: vi.fn(),
  getRedirectResult: vi.fn(),
  GoogleAuthProvider: Object.assign(
    vi.fn(function GoogleAuthProvider() {
      return { setCustomParameters: vi.fn() };
    }),
    { credential: vi.fn((idToken: string) => ({ idToken })) }
  ),
}));

const createAuthRuntime = (): AuthRuntime => {
  const auth = { currentUser: null } as firebaseAuth.Auth;
  return {
    auth,
    ready: Promise.resolve(),
    getCurrentUser: vi.fn(() => auth.currentUser),
  };
};

describe('auth runtime injection', () => {
  let recordAuthPerfEventSpy: ReturnType<typeof vi.spyOn>;
  let authorizeCurrentFirebaseUserSpy: ReturnType<typeof vi.spyOn>;
  let authorizeFirebaseUserSpy: ReturnType<typeof vi.spyOn>;
  let consumeE2EPopupMockUserSpy: ReturnType<typeof vi.spyOn>;
  let isAuthBootstrapPendingSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    recordAuthPerfEventSpy = vi
      .spyOn(censusStartupPerf, 'recordAuthPerfEvent')
      .mockImplementation(() => {});
    vi.spyOn(authE2ERuntime, 'consumeE2EPopupDelayMs').mockReturnValue(0);
    vi.spyOn(authE2ERuntime, 'consumeE2EPopupErrorCode').mockReturnValue(null);
    consumeE2EPopupMockUserSpy = vi
      .spyOn(authE2ERuntime, 'consumeE2EPopupMockUser')
      .mockReturnValue(null);
    vi.spyOn(authE2ERuntime, 'consumeE2ERedirectPendingUser').mockReturnValue(null);
    vi.spyOn(authE2ERuntime, 'readE2ERedirectMode').mockReturnValue(null);
    authorizeCurrentFirebaseUserSpy = vi
      .spyOn(authAccessResolution, 'authorizeCurrentFirebaseUser')
      .mockResolvedValue(null);
    authorizeFirebaseUserSpy = vi
      .spyOn(authAccessResolution, 'authorizeFirebaseUser')
      .mockImplementation(async (user: { uid: string; email: string | null }) => ({
        uid: user.uid,
        email: user.email,
        displayName: 'Injected User',
        role: 'admin',
      }));
    vi.spyOn(authRedirectSupportController, 'getAuthRedirectRuntimeSupport').mockReturnValue({
      isLocalhostRuntime: false,
      preferRedirectOnLocalhost: false,
      canUseRedirectAuth: true,
      supportLevel: 'ready',
      redirectDisabledReason: null,
      supportSummary: null,
      supportAction: null,
      recommendedFlowLabel: 'Ventana de Google',
      authDomain: 'test.firebaseapp.com',
      usesFirebaseHostedAuthDomain: true,
    });
    vi.spyOn(authBootstrapState, 'clearAuthBootstrapPending').mockImplementation(() => {});
    isAuthBootstrapPendingSpy = vi
      .spyOn(authBootstrapState, 'isAuthBootstrapPending')
      .mockReturnValue(false);
    vi.spyOn(authBootstrapState, 'markAuthBootstrapPending').mockImplementation(() => {});
    vi.spyOn(authPolicy, 'resolveGeneralLoginAccessForEmail').mockResolvedValue({
      allowed: true,
      role: 'admin',
      resolution: 'authorized',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses the injected runtime for Google popup auth', async () => {
    const authRuntime = createAuthRuntime();
    vi.mocked(firebaseAuth.signInWithPopup).mockResolvedValue({
      user: { uid: 'google-1', email: 'admin@hospital.cl' },
    } as unknown as firebaseAuth.UserCredential);

    await signInWithGoogle({ authRuntime });

    expect(firebaseAuth.signInWithPopup).toHaveBeenCalledWith(
      authRuntime.auth,
      expect.anything(),
      firebaseAuth.browserPopupRedirectResolver
    );
    expect(recordAuthPerfEventSpy).not.toHaveBeenCalled();
  });

  it.each(['popup', 'gis'] as const)(
    'records %s authentication only after Firebase resolves, before pending role authorization',
    async path => {
      let sequence = 0;
      let now = 10;
      const model = createCensusPerfModel({
        now: () => now,
        id: () => 'attempt-' + ++sequence,
        timeOrigin: 0,
        environment: 'development',
      });
      const id = model.begin(path === 'popup' ? 'app_button' : 'google_button');
      if (path === 'gis') model.receiveCredential();
      recordAuthPerfEventSpy.mockImplementation(model.auth);
      let resolveFirebase!: (value: firebaseAuth.UserCredential) => void;
      let resolveRole!: (value: AuthUser) => void;
      const exchange = new Promise<firebaseAuth.UserCredential>(resolve => {
        resolveFirebase = resolve;
      });
      const role = new Promise<AuthUser>(resolve => {
        resolveRole = resolve;
      });
      const exchangeMock =
        path === 'popup'
          ? vi.mocked(firebaseAuth.signInWithPopup)
          : vi.mocked(firebaseAuth.signInWithCredential);
      exchangeMock.mockReturnValueOnce(exchange);
      authorizeFirebaseUserSpy.mockReturnValueOnce(role);
      const pending = signInWithGoogle({
        authRuntime: createAuthRuntime(),
        perfAttemptId: id,
        ...(path === 'gis'
          ? { googleCredential: { idToken: 'synthetic-sensitive-token', isCurrent: () => true } }
          : {}),
      });
      await vi.waitFor(() => expect(exchangeMock).toHaveBeenCalledOnce());
      expect(recordAuthPerfEventSpy).not.toHaveBeenCalled();
      now = 20;
      resolveFirebase({
        user: { uid: 'user-1', email: 'sensitive@hospital.cl' },
      } as firebaseAuth.UserCredential);
      await vi.waitFor(() => expect(authorizeFirebaseUserSpy).toHaveBeenCalledOnce());
      expect(recordAuthPerfEventSpy.mock.calls).toEqual([
        [id, 'credential_received'],
        [id, 'authenticated'],
      ]);
      expect(model.snapshot().authAttempts[0].events).toEqual({
        started: 10,
        credential_received: path === 'gis' ? 10 : 20,
        authenticated: 20,
      });
      const audit = JSON.stringify(model.snapshot());
      expect(audit).not.toContain('synthetic-sensitive-token');
      expect(audit).not.toContain('sensitive@hospital.cl');
      resolveRole({
        uid: 'user-1',
        email: 'sensitive@hospital.cl',
        displayName: 'User',
        role: 'admin',
      });
      await expect(pending).resolves.toMatchObject({ role: 'admin' });
    }
  );

  it.each(['popup', 'gis', 'token-construction', 'obsolete-credential'] as const)(
    'does not record authentication for %s failure before Firebase result',
    async path => {
      const failure = Object.assign(new Error('synthetic exchange failure'), {
        code: 'auth/network-request-failed',
      });
      if (path === 'popup') vi.mocked(firebaseAuth.signInWithPopup).mockRejectedValueOnce(failure);
      if (path === 'gis')
        vi.mocked(firebaseAuth.signInWithCredential).mockRejectedValueOnce(failure);
      if (path === 'token-construction')
        vi.mocked(firebaseAuth.GoogleAuthProvider.credential).mockImplementationOnce(() => {
          throw failure;
        });
      await expect(
        signInWithGoogle({
          authRuntime: createAuthRuntime(),
          perfAttemptId: 'attempt-1',
          ...(path !== 'popup'
            ? {
                googleCredential: {
                  idToken: 'synthetic-sensitive-token',
                  isCurrent: () => path !== 'obsolete-credential',
                },
              }
            : {}),
        })
      ).rejects.toBeDefined();
      expect(recordAuthPerfEventSpy).not.toHaveBeenCalled();
      expect(authorizeFirebaseUserSpy).not.toHaveBeenCalled();
    }
  );

  it.each(['existing-session', 'e2e-fixture'] as const)(
    'does not invent a Firebase exchange for %s',
    async path => {
      const user: AuthUser = {
        uid: 'existing-1',
        email: 'spec@hospital.cl',
        displayName: 'Existing',
        role: 'admin',
      };
      if (path === 'existing-session') authorizeCurrentFirebaseUserSpy.mockResolvedValueOnce(user);
      else consumeE2EPopupMockUserSpy.mockReturnValueOnce(user);
      await expect(
        signInWithGoogle({ authRuntime: createAuthRuntime(), perfAttemptId: 'attempt-1' })
      ).resolves.toEqual(user);
      expect(firebaseAuth.signInWithPopup).not.toHaveBeenCalled();
      expect(firebaseAuth.signInWithCredential).not.toHaveBeenCalled();
      expect(recordAuthPerfEventSpy).not.toHaveBeenCalled();
    }
  );

  it('does not let either metric write failure prevent role authorization and login', async () => {
    recordAuthPerfEventSpy.mockImplementation(() => {
      throw new Error('audit unavailable');
    });
    vi.mocked(firebaseAuth.signInWithPopup).mockResolvedValueOnce({
      user: { uid: 'google-1', email: 'admin@hospital.cl' },
    } as firebaseAuth.UserCredential);
    await expect(
      signInWithGoogle({ authRuntime: createAuthRuntime(), perfAttemptId: 'attempt-1' })
    ).resolves.toMatchObject({ uid: 'google-1', role: 'admin' });
    expect(recordAuthPerfEventSpy.mock.calls).toEqual([
      ['attempt-1', 'credential_received'],
      ['attempt-1', 'authenticated'],
    ]);
    expect(authorizeFirebaseUserSpy).toHaveBeenCalledOnce();
  });

  it('records authenticated but never authorized when role validation rejects', async () => {
    vi.mocked(firebaseAuth.signInWithPopup).mockResolvedValueOnce({
      user: { uid: 'google-1', email: 'admin@hospital.cl' },
    } as firebaseAuth.UserCredential);
    authorizeFirebaseUserSpy.mockRejectedValueOnce(new Error('no autorizado'));
    await expect(
      signInWithGoogle({ authRuntime: createAuthRuntime(), perfAttemptId: 'attempt-1' })
    ).rejects.toThrow('no autorizado');
    expect(recordAuthPerfEventSpy.mock.calls).toEqual([
      ['attempt-1', 'credential_received'],
      ['attempt-1', 'authenticated'],
    ]);
  });

  it('exchanges a current GIS credential in the same Firebase runtime without popup', async () => {
    const authRuntime = createAuthRuntime();
    const firebaseUser = { uid: 'fedcm-1', email: 'admin@hospital.cl' } as firebaseAuth.User;
    vi.mocked(firebaseAuth.signInWithCredential).mockImplementation(async () => {
      Object.assign(authRuntime.auth, { currentUser: firebaseUser });
      return { user: firebaseUser } as firebaseAuth.UserCredential;
    });
    const user = await signInWithGoogle({
      authRuntime,
      googleCredential: {
        idToken: 'test-auth-token',
        isCurrent: () => true,
      },
    });
    expect(user).toMatchObject({ uid: 'fedcm-1', role: 'admin' });
    expect(firebaseAuth.signInWithCredential).toHaveBeenCalledWith(authRuntime.auth, {
      idToken: 'test-auth-token',
    });
    expect(firebaseAuth.signInWithPopup).not.toHaveBeenCalled();
  });

  it('does not exchange an obsolete GIS credential or navigate as fallback', async () => {
    await expect(
      signInWithGoogle({
        authRuntime: createAuthRuntime(),
        googleCredential: {
          idToken: 'dummy',
          isCurrent: () => false,
        },
      })
    ).rejects.toMatchObject({ code: 'auth/cancelled-popup-request' });
    expect(firebaseAuth.signInWithCredential).not.toHaveBeenCalled();
    expect(firebaseAuth.signInWithPopup).not.toHaveBeenCalled();
    expect(firebaseAuth.signInWithRedirect).not.toHaveBeenCalled();
  });

  it('falls back to redirect auth when popup flow hits a recoverable COOP error', async () => {
    const authRuntime = createAuthRuntime();
    vi.mocked(firebaseAuth.signInWithPopup).mockRejectedValue(
      new Error('INTERNAL ASSERTION FAILED: Cross-Origin-Opener-Policy')
    );

    await expect(signInWithGoogle({ authRuntime })).rejects.toMatchObject({
      code: 'auth/popup-coop-blocked',
    });

    expect(firebaseAuth.signInWithRedirect).toHaveBeenCalledWith(
      authRuntime.auth,
      expect.anything(),
      firebaseAuth.browserPopupRedirectResolver
    );
  });

  it('uses the injected runtime for redirect auth start and result handling', async () => {
    const authRuntime = createAuthRuntime();
    isAuthBootstrapPendingSpy.mockReturnValueOnce(true);
    vi.mocked(firebaseAuth.getRedirectResult).mockResolvedValue({
      user: { uid: 'redirect-1', email: 'admin@hospital.cl' },
    } as unknown as firebaseAuth.UserCredential);

    await signInWithGoogleRedirect({ authRuntime });
    await handleSignInRedirectResult({ authRuntime });

    expect(firebaseAuth.signInWithRedirect).toHaveBeenCalledWith(
      authRuntime.auth,
      expect.anything(),
      firebaseAuth.browserPopupRedirectResolver
    );
    expect(firebaseAuth.getRedirectResult).toHaveBeenCalledWith(
      authRuntime.auth,
      firebaseAuth.browserPopupRedirectResolver
    );
  });

  it('skips getRedirectResult on startup when no redirect or Google login attempt is pending', async () => {
    const authRuntime = createAuthRuntime();

    const result = await handleSignInRedirectResult({ authRuntime });

    expect(result).toBeNull();
    expect(firebaseAuth.getRedirectResult).not.toHaveBeenCalled();
  });

  it('reads the current user from the injected runtime for session helpers', async () => {
    const authRuntime = createAuthRuntime();
    const runtimeUser = {
      uid: 'runtime-user',
      email: 'admin@hospital.cl',
    } as firebaseAuth.User;
    authRuntime.getCurrentUser = vi.fn(() => runtimeUser);

    expect(hasActiveFirebaseSession({ authRuntime })).toBe(true);
  });
});
