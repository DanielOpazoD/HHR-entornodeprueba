import { clearConfirmedAuthRole } from '@/services/auth/authRoleLookup';
import { useEffect, useRef, useState } from 'react';
import { startSessionActivityMonitor } from '@/services/auth/sessionActivityMonitor';
import {
  beginPendingLogout,
  markRecentInactivityLogout,
  markRecentManualLogout,
} from '@/services/auth/authLogoutState';
import { dispatchSessionInactivityWarning } from '@/shared/runtime/sessionInactivityEvent';
import {
  clearPersistedFirebaseAuthState,
  clearRecentAuthenticatedSessionHint,
} from '@/services/auth/authStorageHints';
import { createUnauthenticatedAuthSessionState } from '@/services/auth/authSessionState';
import type { AuthSessionState } from '@/types/authSessionTypes';
import type { AuthUser } from '@/types/authRoleTypes';
import { safeJsonParse } from '@/utils/jsonUtils';
import { authStateLogger } from '@/hooks/hookLoggers';
import { clearSessionScopedClientState } from '@/services/session/sessionScopedStorageService';
import { clearQueryCache } from '@/config/queryCacheClearRegistry';
import { broadcastLogout } from '@/services/auth/authBroadcastChannel';
import { clearCachedUserAvatarProfiles } from '@/services/user-profile/userAvatarProfileCache';
import { flushPendingAuditEvents } from '@/services/admin/auditPendingEvents';
import { defaultAuthRuntime } from '@/services/firebase-runtime/authRuntime';
import { scheduleWhenIdle } from '@/shared/runtime/deferredIdleSchedule';
import { isE2ERuntimeEnabled } from '@/shared/runtime/e2eRuntime';

export const getE2EBootstrapUser = (): AuthUser | null => {
  if (!isE2ERuntimeEnabled() || typeof window === 'undefined' || !window.__HHR_E2E_OVERRIDE__) {
    return null;
  }

  const storedUser = localStorage.getItem('hhr_e2e_bootstrap_user');
  return safeJsonParse<AuthUser | null>(storedUser, null);
};

export const useOnlineStatus = (): boolean => {
  const [isOnline, setIsOnline] = useState(window.navigator.onLine);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return isOnline;
};

export const useFirebaseConnectionStatus = (
  user: AuthUser | null,
  isOnline: boolean,
  hasActiveFirebaseSession: () => boolean
): boolean => {
  const [isFirebaseConnected, setIsFirebaseConnected] = useState(
    () => isOnline && (Boolean(user) || hasActiveFirebaseSession())
  );

  useEffect(() => {
    let active = true;
    const syncConnection = () => {
      if (!active) {
        return;
      }
      const hasSession = hasActiveFirebaseSession();
      setIsFirebaseConnected(isOnline && (hasSession || Boolean(user)));
    };

    syncConnection();
    if (!isOnline || user || hasActiveFirebaseSession()) {
      return () => {
        active = false;
      };
    }

    // Re-check once Firebase Auth finishes initializing instead of polling every second.
    void defaultAuthRuntime.ready
      .then(() => {
        syncConnection();
      })
      .catch(() => {
        // Keep disconnected state when auth runtime initialization fails.
      });

    return () => {
      active = false;
    };
  }, [user, isOnline, hasActiveFirebaseSession]);

  return isFirebaseConnected;
};

export const resetLocationToLoginRoute = (): void => {
  // The login screen must live on the root route: a refresh from a module URL
  // (e.g. /census) boots with the module preboot surface and flashes it before
  // the login page renders. Normalizing on logout keeps F5 on the login shell.
  if (typeof window === 'undefined') return;
  const { pathname, search, hash } = window.location;
  if (pathname === '/' && !search && !hash) return;
  try {
    window.history.replaceState(window.history.state, '', '/');
  } catch {
    // Best-effort: never let URL cleanup break the logout itself.
  }
};

/** Loading the audit module plus its own 1.5 s delivery budget. */
const LOGOUT_AUDIT_BUDGET_MS = 2_000;
const PENDING_AUDIT_FLUSH_BUDGET_MS = 1_500;

// Fetched once someone signs in (useLogoutAuditPreload), never in the startup bundle.
const loadAuditPort = () => import('@/application/ports/auditPort');

const settleWithin = (task: Promise<unknown>, budgetMs: number): Promise<void> =>
  new Promise(resolve => {
    const timer = setTimeout(resolve, budgetMs);
    const settle = () => {
      clearTimeout(timer);
      resolve();
    };
    task.then(settle, settle);
  });

/**
 * Signed in: fetch the logout audit module now. Signing out must not wait on a download: until
 * this logout signs out of Firebase, a quick next sign-in on the same screen would be closed by it.
 */
export const useLogoutAuditPreload = (userId: string | undefined): void => {
  useEffect(() => {
    if (!userId) return undefined;
    return scheduleWhenIdle(() => {
      void loadAuditPort().catch(() => undefined);
    }, 1_500);
  }, [userId]);
};

/** A tab signed out by another one writes the edits it was still grouping first. */
export const flushPendingAuditEventsBeforeSignOut = (): Promise<void> =>
  settleWithin(flushPendingAuditEvents(), PENDING_AUDIT_FLUSH_BUDGET_MS);

export const createHandleLogout =
  (
    user: AuthUser | null,
    signOut: () => Promise<void>,
    setSessionState: (sessionState: AuthSessionState) => void
  ): ((reason?: 'manual' | 'automatic') => Promise<void>) =>
  async (reason: 'manual' | 'automatic' = 'manual') => {
    // The login form shows at once, but a sign-in there waits until this logout has finished.
    const finishLogout = beginPendingLogout();
    try {
      // 1. Synchronous operations first — cannot be interrupted by navigation or tab close.
      // Clear private caches before exposing the unauthenticated state so no consumer can
      // observe the login screen while previous clinical data remains in memory.
      clearQueryCache();
      clearCachedUserAvatarProfiles();
      setSessionState(createUnauthenticatedAuthSessionState());
      resetLocationToLoginRoute();

      clearConfirmedAuthRole();
      clearRecentAuthenticatedSessionHint();
      // A refresh can happen while the audit still uses the Firebase user in memory.
      clearPersistedFirebaseAuthState();
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.removeItem('hhr_e2e_bootstrap_user');
        }
      } catch {
        // Test-only hint cleanup must never interrupt a real logout.
      }
      if (reason === 'manual') {
        markRecentManualLogout();
      } else if (reason === 'automatic') {
        markRecentInactivityLogout();
      }

      // Notify other tabs so they can perform their own cleanup
      broadcastLogout(reason);

      // 2. Close the audit connection while still signed in: Firestore authenticates a write when
      //    it is sent, so an end event racing sign-out could be rejected. The whole step, loading
      //    the audit module included, is bounded. Anything undelivered
      //    stays queued on the device for the next sign-in.
      // Who is leaving is fixed before any wait: a late callback must not end the next person's
      // connection.
      const email = user?.email;
      const uid = user?.uid;
      if (email) {
        await settleWithin(
          loadAuditPort()
            .then(({ defaultAuditPort }) => defaultAuditPort.logUserLogout(email, reason, uid))
            .catch(error => authStateLogger.warn('Logout audit step rejected', error)),
          LOGOUT_AUDIT_BUDGET_MS
        );
      }

      // 3. Async cleanup — best-effort, one failure does not block others
      const results = await Promise.allSettled([
        clearSessionScopedClientState(reason, async () => {
          try {
            await signOut();
          } finally {
            clearPersistedFirebaseAuthState();
          }
        }),
      ]);

      for (const result of results) {
        if (result.status === 'rejected') {
          authStateLogger.warn('Logout async step rejected', result.reason);
        }
      }
    } finally {
      finishLogout();
    }
  };

export const useInactivityLogout = (
  user: AuthUser | null,
  handleLogout: (reason?: 'manual' | 'automatic') => Promise<void>
): void => {
  const userId = user?.uid;
  const logoutRef = useRef(handleLogout);
  useEffect(() => {
    logoutRef.current = handleLogout;
  }, [handleLogout]);
  useEffect(() => {
    if (!userId) return;
    return startSessionActivityMonitor(
      userId,
      () => {
        authStateLogger.warn('Logout due to inactivity');
        void logoutRef.current('automatic');
      },
      window,
      {
        onWarning: remainingMs => {
          dispatchSessionInactivityWarning(remainingMs);
        },
      }
    );
  }, [userId]);
};
