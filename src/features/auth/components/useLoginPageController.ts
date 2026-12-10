import { useEffect, useState } from 'react';
import {
  isPopupCancellationAuthError,
  isPopupOpenFailureAuthError,
  isPopupRecoverableAuthError,
  resolveAuthErrorCode,
} from '@/services/auth/authErrorPolicy';
import { AUTH_UI_COPY } from '@/services/auth/authUiCopy';
import {
  executeGoogleSignIn,
  executeGoogleSignInWarmup,
} from '@/application/auth/authSessionUseCases';
import { isAuthBootstrapPending } from '@/services/auth/authBootstrapState';
import { getCurrentAuthSessionState } from '@/services/auth/authSession';
import {
  clearGoogleLoginAttemptHint,
  markGoogleLoginAttemptHint,
} from '@/services/auth/authStorageHints';
import { createScopedLogger } from '@/services/utils/loggerScope';
import { getGoogleLoginLockStatus } from '@/services/auth/googleLoginLock';
import {
  type LoginBackgroundMode,
  persistLoginBackgroundMode,
  resolveInitialLoginBackgroundMode,
} from '@/hooks/controllers/loginBackgroundModeController';
import { clearRecentAuthRoleLookups } from '@/services/auth/authRoleLookup';
import {
  consumeRecentInactivityLogout,
  INACTIVITY_LOGOUT_NOTICE_MESSAGE,
} from '@/services/auth/authLogoutState';
import { markPerf } from '@/shared/runtime/perfAudit';
import {
  beginAuthPerfAttempt,
  receiveAuthPerfCredential,
  recordAuthPerfEvent,
} from '@/shared/runtime/censusStartupPerf';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';

const POPUP_RECOVERY_GRACE_MS = 1800;
const POPUP_RECOVERY_POLL_MS = 100;
const POPUP_CANCELLATION_SETTLE_MS = 500;
const loginPageLogger = createScopedLogger('LoginPage');

const waitForRecoverablePopupResolution = async (): Promise<boolean> => {
  const hasResolvedSession = () => getCurrentAuthSessionState().status !== 'unauthenticated';
  if (hasResolvedSession() || isAuthBootstrapPending()) {
    return true;
  }

  const startedAt = Date.now();

  while (Date.now() - startedAt < POPUP_RECOVERY_GRACE_MS) {
    await new Promise(resolve => setTimeout(resolve, POPUP_RECOVERY_POLL_MS));
    if (hasResolvedSession() || isAuthBootstrapPending()) {
      return true;
    }
  }

  return false;
};

const waitForPopupCancellationSettlement = async (): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, POPUP_CANCELLATION_SETTLE_MS));
};

// The "popup blocked" copy is reserved for errors where the Google window
// could not open/close; other recoverable issues (timeout, network) keep their
// own accurate message instead of blaming the popup blocker.
const resolveRecoverablePopupErrorMessage = (errorLike: {
  code?: string;
  message?: string;
}): string =>
  isPopupOpenFailureAuthError(errorLike)
    ? AUTH_UI_COPY.blockedPopupStayOnPage
    : errorLike.message || AUTH_UI_COPY.blockedPopupStayOnPage;

export interface LoginPageControllerState {
  error: string | null;
  errorCode: string | null;
  isGoogleLoading: boolean;
  isAnyLoading: boolean;
  isDayGradient: boolean;
  backgroundMode: LoginBackgroundMode;
  canRetryGoogleSignIn: boolean;
  handleGoogleSignIn: (credential?: { idToken: string; isCurrent: () => boolean }) => Promise<void>;
  toggleBackgroundMode: () => void;
}

export interface LoginPageInitialAuthError {
  message: string;
  code?: string | null;
}

export const useLoginPageController = (
  onLoginSuccess: () => void,
  initialAuthError?: LoginPageInitialAuthError | null,
  onPreloadPostLoginRoute?: () => void
): LoginPageControllerState => {
  const [initialInactivityNotice] = useState<boolean>(() =>
    !initialAuthError?.message ? consumeRecentInactivityLogout() : false
  );
  const [error, setError] = useState<string | null>(
    initialAuthError?.message ?? (initialInactivityNotice ? INACTIVITY_LOGOUT_NOTICE_MESSAGE : null)
  );
  const [errorCode, setErrorCode] = useState<string | null>(
    initialAuthError?.code ?? (initialInactivityNotice ? 'auth/inactivity-timeout' : null)
  );
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);
  const [backgroundMode, setBackgroundMode] = useState<LoginBackgroundMode>(
    resolveInitialLoginBackgroundMode
  );
  useEffect(() => {
    // Warm Firebase auth while the user reads the login screen. Functions
    // stays deferred until an online callable request.
    executeGoogleSignInWarmup();
  }, []);

  if (
    useChangedOnRender([initialAuthError?.code, initialAuthError?.message]) &&
    initialAuthError?.message
  ) {
    setError(initialAuthError.message);
    setErrorCode(initialAuthError.code ?? null);
  }

  const handleGoogleSignIn = async (credential?: { idToken: string; isCurrent: () => boolean }) => {
    setError(null);
    setErrorCode(null);
    const lockStatus = getGoogleLoginLockStatus();
    if (lockStatus.active && !lockStatus.ownedByCurrentTab) {
      const seconds = Math.max(1, Math.ceil(lockStatus.remainingMs / 1000));
      setErrorCode('auth/multi-tab-login-in-progress');
      setError(
        `Otra pestaña de HHR está completando el ingreso con Google. Continúa allí o reintenta en ${seconds}s.`
      );
      return;
    }
    // Measure accepted handler entry after the cross-tab lock check. GIS may
    // deliver a credential without an observed click; the runtime labels that
    // boundary credential_received rather than inventing a button-click time.
    let authPerfAttemptId: string | undefined;
    try {
      authPerfAttemptId = credential
        ? receiveAuthPerfCredential()
        : beginAuthPerfAttempt('app_button');
    } catch {
      // Optional instrumentation must not block authentication.
    }
    let authPerfFinished = false;
    const finishAuthPerfAttempt = (event: 'authorized' | 'failed' | 'cancelled') => {
      if (authPerfFinished) return;
      authPerfFinished = true;
      try {
        recordAuthPerfEvent(authPerfAttemptId, event);
      } catch {
        // Do not route audit failures into the authentication error flow.
      }
    };

    setIsGoogleLoading(true);
    clearRecentAuthRoleLookups();
    markGoogleLoginAttemptHint();
    markPerf('auth-login:click');

    try {
      const attempt =
        authPerfAttemptId !== undefined
          ? executeGoogleSignIn(credential, authPerfAttemptId)
          : credential
            ? executeGoogleSignIn(credential)
            : executeGoogleSignIn();
      onPreloadPostLoginRoute?.();
      const outcome = await attempt;
      if (outcome.status === 'success') {
        finishAuthPerfAttempt(outcome.data.status === 'authorized' ? 'authorized' : 'failed');
        clearGoogleLoginAttemptHint();
        onLoginSuccess();
        return;
      }

      const issue = outcome.issues[0];
      const errorLike = {
        code: issue?.code || outcome.reason || 'auth/google-signin-failed',
        message:
          issue?.userSafeMessage ||
          outcome.userSafeMessage ||
          issue?.message ||
          'Error al iniciar sesión con Google',
      };
      const isPopupIssue = isPopupRecoverableAuthError(errorLike);
      const isPopupCancellation = isPopupCancellationAuthError(errorLike);
      const resolvedErrorCode = resolveAuthErrorCode(errorLike);
      finishAuthPerfAttempt(isPopupCancellation ? 'cancelled' : 'failed');

      if (isPopupCancellation) {
        clearGoogleLoginAttemptHint();
        setErrorCode(null);
        setError(null);
        await waitForPopupCancellationSettlement();
      } else if (isPopupIssue) {
        if (await waitForRecoverablePopupResolution()) {
          return;
        }
        clearGoogleLoginAttemptHint();
        setErrorCode(resolvedErrorCode || 'auth/popup-recoverable');
        setError(resolveRecoverablePopupErrorMessage(errorLike));
      } else {
        clearGoogleLoginAttemptHint();
        loginPageLogger.warn('Google sign-in failed', outcome);
        setErrorCode(resolvedErrorCode || 'auth/google-signin-failed');
        setError(errorLike.message);
      }
      return;
    } catch (err: unknown) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      const isPopupIssue = isPopupRecoverableAuthError(err);
      const isPopupCancellation = isPopupCancellationAuthError(err);
      const resolvedErrorCode = resolveAuthErrorCode(err);
      finishAuthPerfAttempt(isPopupCancellation ? 'cancelled' : 'failed');

      if (isPopupCancellation) {
        clearGoogleLoginAttemptHint();
        setErrorCode(null);
        setError(null);
        await waitForPopupCancellationSettlement();
      } else if (isPopupIssue) {
        if (await waitForRecoverablePopupResolution()) {
          return;
        }
        clearGoogleLoginAttemptHint();
        setErrorCode(resolvedErrorCode || 'auth/popup-recoverable');
        setError(
          resolveRecoverablePopupErrorMessage({
            code: resolvedErrorCode || undefined,
            message: errorMessage,
          })
        );
      } else {
        clearGoogleLoginAttemptHint();
        loginPageLogger.warn('Google sign-in failed', err);
        setErrorCode(resolvedErrorCode || 'auth/google-signin-failed');
        setError(errorMessage || 'Error al iniciar sesión con Google');
      }
    } finally {
      setIsGoogleLoading(false);
    }
  };

  const toggleBackgroundMode = () => {
    setBackgroundMode(prev => {
      const nextMode = prev === 'day' ? 'night' : 'day';
      persistLoginBackgroundMode(nextMode);
      return nextMode;
    });
  };

  const isDayGradient = backgroundMode === 'day';

  return {
    error,
    errorCode,
    isGoogleLoading,
    isAnyLoading: isGoogleLoading,
    isDayGradient,
    backgroundMode,
    canRetryGoogleSignIn: errorCode === 'auth/role-validation-unavailable' && !isGoogleLoading,
    handleGoogleSignIn,
    toggleBackgroundMode,
  };
};
