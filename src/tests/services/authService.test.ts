// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { signInWithGoogleRedirect, handleSignInRedirectResult } from '@/services/auth/authFallback';
import { signOut } from '@/services/auth/authSession';
import * as authRedirectRuntime from '@/services/auth/authRedirectSupportController';
import * as firebaseAuth from 'firebase/auth';
import { signInWithGoogle, warmGoogleSignInRuntime } from '@/services/auth/authGoogleFlow';
import { defaultFunctionsRuntime } from '@/services/firebase-runtime/functionsRuntime';
vi.unmock('../../services/auth/authFallback');
vi.unmock('../../services/auth/authSession');
vi.unmock('@/services/auth/authSession');

const mockCheckUserRoleCallable = vi.fn();

// Mock setup for canonical auth public entrypoints
vi.mock('firebase/auth', () => {
  const GoogleAuthProvider = vi.fn();
  (
    GoogleAuthProvider as unknown as { prototype: { setCustomParameters: () => void } }
  ).prototype.setCustomParameters = vi.fn();

  return {
    browserPopupRedirectResolver: { type: 'POPUP_REDIRECT_RESOLVER' },
    signInWithPopup: vi.fn(),
    signOut: vi.fn(),
    onAuthStateChanged: vi.fn(),
    GoogleAuthProvider,
    signInAnonymously: vi.fn(),
    signInWithRedirect: vi.fn(),
    getRedirectResult: vi.fn(),
  };
});

vi.mock('firebase/functions', () => ({
  httpsCallable: vi.fn((_functions: unknown, callableName: string) => {
    if (callableName === 'checkUserRoleSantiago') {
      return mockCheckUserRoleCallable;
    }
    return vi.fn().mockResolvedValue({ data: {} });
  }),
}));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn(),
  getDocs: vi.fn(),
  query: vi.fn(),
  where: vi.fn(),
}));

describe('auth public entrypoints', () => {
  const AUTH_BOOTSTRAP_PENDING_KEY = 'hhr_auth_bootstrap_pending_v1';
  const GOOGLE_LOGIN_LOCK_KEY = 'hhr_google_login_lock_v1';
  const defaultRedirectRuntimeSupport: authRedirectRuntime.AuthRedirectRuntimeSupport = {
    isLocalhostRuntime: false,
    preferRedirectOnLocalhost: false,
    canUseRedirectAuth: true,
    supportLevel: 'ready',
    redirectDisabledReason: null,
    supportSummary: null,
    supportAction: null,
    recommendedFlowLabel: 'Acceso alternativo',
    authDomain: 'hospitalhangaroa.firebaseapp.com',
    usesFirebaseHostedAuthDomain: true,
  };
  const originalLocation = window.location;
  const setLocation = (pathname: string, hostname = originalLocation.hostname) => {
    Reflect.deleteProperty(window, 'location');
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, pathname, hostname },
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(authRedirectRuntime, 'getAuthRedirectRuntimeSupport').mockReturnValue(
      defaultRedirectRuntimeSupport
    );
    localStorage.removeItem(AUTH_BOOTSTRAP_PENDING_KEY);
    sessionStorage.removeItem(AUTH_BOOTSTRAP_PENDING_KEY);
    localStorage.removeItem(GOOGLE_LOGIN_LOCK_KEY);
    mockCheckUserRoleCallable.mockResolvedValue({
      data: { role: 'unauthorized' },
    });
    setLocation('/');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not fetch network-only Functions when the login warms auth', async () => {
    const getFunctions = vi.spyOn(defaultFunctionsRuntime, 'getFunctions');
    try {
      warmGoogleSignInRuntime();
      await Promise.resolve();
      expect(getFunctions).not.toHaveBeenCalled();
    } finally {
      getFunctions.mockRestore();
    }
  });

  describe('signInWithGoogle', () => {
    it('should succeed for authorized users resolved from config roles', async () => {
      const mockResult = {
        user: {
          uid: 'google-123',
          email: 'specialist@hospital.cl',
          displayName: 'Specialist Google',
        },
      };
      mockCheckUserRoleCallable.mockResolvedValue({
        data: { role: 'doctor_specialist' },
      });

      vi.mocked(firebaseAuth.signInWithPopup).mockResolvedValue(
        mockResult as unknown as firebaseAuth.UserCredential
      );

      const result = await signInWithGoogle();

      expect(result.uid).toBe('google-123');
      expect(result.role).toBe('doctor_specialist');
    });

    it('should fail with multi-tab guidance when another tab lock is active', async () => {
      localStorage.setItem(
        GOOGLE_LOGIN_LOCK_KEY,
        JSON.stringify({ owner: 'external-tab', timestamp: 9999999999999 })
      );

      await expect(signInWithGoogle()).rejects.toThrow(/otra pestaña.*\d+s/i);
      expect(firebaseAuth.signInWithPopup).not.toHaveBeenCalled();
    });

    it('should map INTERNAL ASSERTION popup failures to fallback auth error code', async () => {
      vi.mocked(firebaseAuth.signInWithPopup).mockRejectedValue(
        new Error('INTERNAL ASSERTION FAILED: Cross-Origin-Opener-Policy')
      );

      await expect(signInWithGoogle()).rejects.toMatchObject({
        code: 'auth/popup-coop-blocked',
      });
    });

    it('should start redirect fallback on localhost after a recoverable popup failure', async () => {
      vi.spyOn(authRedirectRuntime, 'getAuthRedirectRuntimeSupport').mockReturnValue({
        ...defaultRedirectRuntimeSupport,
        isLocalhostRuntime: true,
        canUseRedirectAuth: false,
        supportLevel: 'disabled',
        redirectDisabledReason:
          'En este equipo el acceso alternativo está desactivado para evitar bucles de acceso en el navegador.',
        supportSummary:
          'En localhost el sistema prefiere la ventana normal de Google y evita cambiar de pestaña automáticamente.',
        supportAction:
          'Si la ventana no aparece, usa el botón principal otra vez o revisa si el navegador bloqueó ventanas emergentes.',
        recommendedFlowLabel: 'Ventana de Google',
      });
      vi.mocked(firebaseAuth.signInWithPopup).mockRejectedValue({
        code: 'auth/popup-blocked',
        message: 'popup blocked',
      });

      await expect(signInWithGoogle()).rejects.toMatchObject({
        code: 'auth/popup-blocked',
      });

      expect(firebaseAuth.signInWithRedirect).toHaveBeenCalled();
    });

    it('should not start redirect fallback when the popup request is cancelled', async () => {
      vi.mocked(firebaseAuth.signInWithPopup).mockRejectedValue({
        code: 'auth/cancelled-popup-request',
        message: 'cancelled-popup-request',
      });

      await expect(signInWithGoogle()).rejects.toMatchObject({
        code: 'auth/cancelled-popup-request',
      });

      expect(firebaseAuth.signInWithRedirect).not.toHaveBeenCalled();
    });

    it('should keep the popup flow pending when Google selection takes a long time', async () => {
      vi.useFakeTimers();
      vi.mocked(firebaseAuth.signInWithPopup).mockImplementation(
        () => new Promise(() => {}) as Promise<firebaseAuth.UserCredential>
      );

      let settled = false;
      void signInWithGoogle().then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        }
      );

      // A user can legitimately spend >30s inside the Google popup (account
      // picker + password + 2FA); the flow must stay pending well past that.
      await vi.advanceTimersByTimeAsync(60000);
      expect(settled).toBe(false);
    });

    it('should fail cleanly when the Google popup never settles', async () => {
      vi.useFakeTimers();
      vi.mocked(firebaseAuth.signInWithPopup).mockImplementation(
        () => new Promise(() => {}) as Promise<firebaseAuth.UserCredential>
      );

      let rejectedError: unknown = null;
      void signInWithGoogle().catch(error => {
        rejectedError = error;
      });

      await vi.waitFor(() => expect(firebaseAuth.signInWithPopup).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(121000);
      await Promise.resolve();

      expect(rejectedError).toMatchObject({ code: 'auth/popup-timeout' });
      expect(localStorage.getItem(GOOGLE_LOGIN_LOCK_KEY)).toBeNull();
    });
  });

  describe('signOut', () => {
    it('should sign out and clear cache', async () => {
      await signOut();
      expect(firebaseAuth.signOut).toHaveBeenCalled();
    });
  });

  describe('handleSignInRedirectResult', () => {
    it('skips getRedirectResult and returns null when no redirect or Google attempt is pending', async () => {
      const result = await handleSignInRedirectResult();
      expect(result).toBeNull();
      expect(firebaseAuth.getRedirectResult).not.toHaveBeenCalled();
    });

    it('should return authorized session state when redirect succeeds', async () => {
      sessionStorage.setItem(
        AUTH_BOOTSTRAP_PENDING_KEY,
        JSON.stringify({ startedAt: Date.now(), mode: 'redirect' })
      );
      vi.mocked(firebaseAuth.getRedirectResult).mockResolvedValue({
        user: { uid: 'redirect-123', email: 'admin@test.com', displayName: 'Admin' },
      } as unknown as firebaseAuth.UserCredential);
      mockCheckUserRoleCallable.mockResolvedValue({
        data: { role: 'admin' },
      });

      const result = await handleSignInRedirectResult();
      expect(result).toEqual(
        expect.objectContaining({
          status: 'authorized',
          user: expect.objectContaining({
            role: 'admin',
          }),
        })
      );
    });

    it('stays quiet when an orphaned pending flag finishes without result', async () => {
      // Without the per-tab login-attempt hint this tab has no active Google
      // flow, so an orphaned pending flag must not surface a scary error.
      sessionStorage.setItem(
        AUTH_BOOTSTRAP_PENDING_KEY,
        JSON.stringify({ startedAt: 9999999999999, mode: 'redirect' })
      );
      vi.mocked(firebaseAuth.getRedirectResult).mockResolvedValue(null);

      const result = await handleSignInRedirectResult();

      expect(result).toBeNull();
      expect(sessionStorage.getItem(AUTH_BOOTSTRAP_PENDING_KEY)).toBeNull();
    });

    it('ignores and cleans a legacy cross-tab pending flag left in localStorage', async () => {
      localStorage.setItem(
        AUTH_BOOTSTRAP_PENDING_KEY,
        JSON.stringify({ startedAt: 9999999999999, mode: 'redirect' })
      );
      vi.mocked(firebaseAuth.getRedirectResult).mockResolvedValue(null);

      const result = await handleSignInRedirectResult();

      expect(result).toBeNull();
      expect(localStorage.getItem(AUTH_BOOTSTRAP_PENDING_KEY)).toBeNull();
    });

    it('should surface an auth error when a recent Google attempt returns without result', async () => {
      sessionStorage.setItem('hhr_google_login_attempt_pending', String(Date.now()));
      vi.mocked(firebaseAuth.getRedirectResult).mockResolvedValue(null);

      const result = await handleSignInRedirectResult();

      expect(result).toEqual(
        expect.objectContaining({
          status: 'auth_error',
          error: expect.objectContaining({
            code: 'auth/redirect-empty-result',
            retryable: true,
          }),
        })
      );
      expect(sessionStorage.getItem('hhr_google_login_attempt_pending')).toBeNull();
    });
  });

  describe('signInWithGoogleRedirect', () => {
    it('should mark bootstrap as pending before redirect starts', async () => {
      setLocation('/', 'app.hhr.test');

      await signInWithGoogleRedirect();

      expect(firebaseAuth.signInWithRedirect).toHaveBeenCalled();
      expect(sessionStorage.getItem(AUTH_BOOTSTRAP_PENDING_KEY)).not.toBeNull();
    });

    it('should reject redirect flow on localhost when runtime policy disables it', async () => {
      vi.spyOn(authRedirectRuntime, 'getAuthRedirectRuntimeSupport').mockReturnValue({
        ...defaultRedirectRuntimeSupport,
        isLocalhostRuntime: true,
        canUseRedirectAuth: false,
        supportLevel: 'disabled',
        redirectDisabledReason:
          'En este equipo el acceso alternativo está desactivado para evitar bucles de acceso en el navegador.',
        supportSummary:
          'En localhost el sistema prefiere la ventana normal de Google y evita cambiar de pestaña automáticamente.',
        supportAction:
          'Si la ventana no aparece, usa el botón principal otra vez o revisa si el navegador bloqueó ventanas emergentes.',
        recommendedFlowLabel: 'Ventana de Google',
      });

      await expect(signInWithGoogleRedirect()).rejects.toThrow(
        /acceso alternativo está desactivado/i
      );
      expect(firebaseAuth.signInWithRedirect).not.toHaveBeenCalled();
    });
  });
});
