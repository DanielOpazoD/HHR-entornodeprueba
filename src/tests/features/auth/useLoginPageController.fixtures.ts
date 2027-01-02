import { afterEach, beforeEach, vi } from 'vitest';
import * as authBootstrapState from '@/services/auth/authBootstrapState';
import { createApplicationSuccess } from '@/shared/contracts/applicationOutcomeFactories';
import * as censusStartupPerf from '@/shared/runtime/censusStartupPerf';
import type { AuthSessionState } from '@/types/authSessionTypes';

const {
  mockExecuteGoogleSignIn,
  mockExecuteGoogleSignInWarmup,
  mockIsPopupRecoverableAuthError,
  mockIsPopupOpenFailureAuthError,
  mockResolveAuthErrorCode,
  mockIsPopupCancellationAuthError,
  mockIsAuthBootstrapPending,
  mockClearAuthBootstrapPending,
  mockGetCurrentAuthSessionState,
  mockPreloadDefaultPostLoginRoute,
  mockBeginAuthPerfAttempt,
  mockReceiveAuthPerfCredential,
  mockRecordAuthPerfEvent,
} = vi.hoisted(() => ({
  mockExecuteGoogleSignIn: vi.fn(),
  mockExecuteGoogleSignInWarmup: vi.fn(),
  mockIsPopupRecoverableAuthError: vi.fn(),
  mockIsPopupOpenFailureAuthError: vi.fn(),
  mockResolveAuthErrorCode: vi.fn(),
  mockIsPopupCancellationAuthError: vi.fn(),
  mockIsAuthBootstrapPending: vi.fn(),
  mockClearAuthBootstrapPending: vi.fn(),
  mockGetCurrentAuthSessionState: vi.fn(),
  mockPreloadDefaultPostLoginRoute: vi.fn(),
  mockBeginAuthPerfAttempt: vi.fn(),
  mockReceiveAuthPerfCredential: vi.fn(),
  mockRecordAuthPerfEvent: vi.fn(),
}));

export {
  mockExecuteGoogleSignIn,
  mockExecuteGoogleSignInWarmup,
  mockIsPopupRecoverableAuthError,
  mockIsPopupOpenFailureAuthError,
  mockResolveAuthErrorCode,
  mockIsPopupCancellationAuthError,
  mockIsAuthBootstrapPending,
  mockClearAuthBootstrapPending,
  mockGetCurrentAuthSessionState,
  mockPreloadDefaultPostLoginRoute,
  mockBeginAuthPerfAttempt,
  mockReceiveAuthPerfCredential,
  mockRecordAuthPerfEvent,
};

vi.mock('@/application/auth/authSessionUseCases', () => ({
  executeGoogleSignIn: (...args: unknown[]) => mockExecuteGoogleSignIn(...args),
  executeGoogleSignInWarmup: (...args: unknown[]) => mockExecuteGoogleSignInWarmup(...args),
}));

vi.mock('@/services/auth/authErrorPolicy', () => ({
  isPopupRecoverableAuthError: (...args: unknown[]) => mockIsPopupRecoverableAuthError(...args),
  isPopupOpenFailureAuthError: (...args: unknown[]) => mockIsPopupOpenFailureAuthError(...args),
  isPopupCancellationAuthError: (...args: unknown[]) => mockIsPopupCancellationAuthError(...args),
  resolveAuthErrorCode: (...args: unknown[]) => mockResolveAuthErrorCode(...args),
}));

vi.mock('@/services/auth/authSession', () => ({
  getCurrentAuthSessionState: (...args: unknown[]) => mockGetCurrentAuthSessionState(...args),
}));

export const setupLoginPageControllerTests = () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBeginAuthPerfAttempt.mockReset().mockReturnValue('app-attempt');
    mockReceiveAuthPerfCredential.mockReset().mockReturnValue('credential-attempt');
    mockRecordAuthPerfEvent.mockReset();
    vi.spyOn(censusStartupPerf, 'beginAuthPerfAttempt').mockImplementation((...args) =>
      mockBeginAuthPerfAttempt(...args)
    );
    vi.spyOn(censusStartupPerf, 'receiveAuthPerfCredential').mockImplementation((...args) =>
      mockReceiveAuthPerfCredential(...args)
    );
    vi.spyOn(censusStartupPerf, 'recordAuthPerfEvent').mockImplementation((...args) =>
      mockRecordAuthPerfEvent(...args)
    );
    vi.spyOn(authBootstrapState, 'isAuthBootstrapPending').mockImplementation((...args) =>
      mockIsAuthBootstrapPending(...args)
    );
    vi.spyOn(authBootstrapState, 'clearAuthBootstrapPending').mockImplementation((...args) =>
      mockClearAuthBootstrapPending(...args)
    );
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-30T12:00:00.000Z'));
    window.localStorage.clear();
    window.sessionStorage.clear();
    mockIsPopupRecoverableAuthError.mockReturnValue(false);
    mockIsPopupOpenFailureAuthError.mockReturnValue(false);
    mockIsPopupCancellationAuthError.mockReturnValue(false);
    mockResolveAuthErrorCode.mockReturnValue(null);
    mockIsAuthBootstrapPending.mockReturnValue(false);
    mockGetCurrentAuthSessionState.mockReturnValue({
      status: 'unauthenticated',
      user: null,
    });
    mockPreloadDefaultPostLoginRoute.mockResolvedValue(undefined);
    mockExecuteGoogleSignIn.mockResolvedValue(
      createApplicationSuccess<AuthSessionState>({
        status: 'authorized',
        user: {
          uid: 'google-1',
          email: 'test@hospital.cl',
          displayName: 'Google User',
          role: 'admin',
        },
      })
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
};
