import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from 'react';
import { signOut, onAuthSessionStateChange } from '@/services/auth/authSession';
import { hasActiveFirebaseSession } from '@/services/auth/authFallback';
import {
  executeRedirectAuthResolution,
  executeResolvedCurrentAuthSessionState,
} from '@/application/auth/authSessionUseCases';
import type { AuthSessionState } from '@/types/authSessionTypes';
import type { AuthUser, UserRole } from '@/types/authRoleTypes';
export type { AuthSessionState, UserRole };
import {
  createHandleLogout,
  flushPendingAuditEventsBeforeSignOut,
  getE2EBootstrapUser,
  resetLocationToLoginRoute,
  useFirebaseConnectionStatus,
  useInactivityLogout,
  useLogoutAuditPreload,
  useOnlineStatus,
  useResolvedAuthBootstrap,
} from '@/hooks/useAuthStateSupport';
import {
  beginPendingLogout,
  hasRecentManualLogout,
  markRecentManualLogout,
} from '@/services/auth/authLogoutState';
import { useSessionPermissionGuard } from '@/hooks/useSessionPermissionGuard';
import { useNursingSessionMonitor } from '@/hooks/useNursingSessionMonitor';
import { useLatestRef } from '@/hooks/useLatestRef';
import { useAuditConnectionTracker } from '@/hooks/useAuditConnectionTracker';
import { shouldPreserveUnauthorizedSessionReason } from '@/hooks/controllers/authBootstrapController';
import { isAuthBootstrapPending } from '@/services/auth/authBootstrapState';
import {
  clearPersistedFirebaseAuthState,
  clearRecentAuthenticatedSessionHint,
  hasPersistedFirebaseAuthHint,
  hasRecentAuthenticatedSessionHint,
} from '@/services/auth/authStorageHints';
import {
  createAuthenticatingAuthSessionState,
  createAuthErrorSessionState,
  createUnauthenticatedAuthSessionState,
  getAuthSessionStateUser,
} from '@/services/auth/authSessionState';
import {
  type FirestoreSyncState,
  type RemoteSyncRuntimeStatus,
} from '@/services/repositories/repositoryConfig';
import * as sessionScopedStorageService from '@/services/session/sessionScopedStorageService';
import {
  resolveNormalizedAuthOperationalState,
  type NormalizedAuthOperationalState,
} from '@/services/auth/authOperationalState';
import type { AuthRuntimeSnapshot } from '@/services/auth/authRuntimeSnapshot';
import { onAuthChannelMessage } from '@/services/auth/authBroadcastChannel';
import { clearQueryCache } from '@/config/queryCacheClearRegistry';
import { clearConfirmedAuthRole } from '@/services/auth/authRoleLookup';
import { clearCachedUserAvatarProfiles } from '@/services/user-profile/userAvatarProfileCache';
import { matchesActiveSessionGeneration } from '@/services/session/sessionStorageTransition';
import { useNursingHandoffLogout, type NursingLogoutPrompt } from '@/hooks/useNursingHandoffLogout';

const shouldInitializeAsUnauthenticated = (): boolean => {
  const hasActiveSession = hasActiveFirebaseSession();

  if (hasRecentManualLogout() && !hasActiveSession) {
    return true;
  }

  if (hasRecentAuthenticatedSessionHint()) {
    return false;
  }

  return !hasActiveSession && !isAuthBootstrapPending() && !hasPersistedFirebaseAuthHint();
};

/**
 * Return type for the useAuthState hook.
 * Provides user authentication state, role information, and auth actions.
 */
export interface UseAuthStateReturn {
  /** Canonical authentication session state */
  sessionState: AuthSessionState;
  /** Current actor user derived from session state */
  currentUser: AuthUser | null;
  /** Current fully authorized user; excludes anonymous access */
  authorizedUser: AuthUser | null;
  /** True while authentication state is being determined */
  authLoading: boolean;
  /** True if connected to Firebase (either real or anonymous auth) */
  isFirebaseConnected: boolean;
  /** Estado operativo del runtime remoto para sync y suscripciones */
  remoteSyncStatus: RemoteSyncRuntimeStatus;
  /** Estado operativo enriquecido del runtime remoto */
  remoteSyncState: FirestoreSyncState;
  /** Snapshot operativo de auth bootstrap y sesión */
  authRuntime: AuthRuntimeSnapshot;
  /** Signs out the current user */
  handleLogout: (reason?: 'manual' | 'automatic') => Promise<void>;
  logoutPrompt?: NursingLogoutPrompt | null;

  // Role-based properties
  /** Current user's role */
  role: UserRole;
  /** True if user has edit permissions in at least one module */
  isEditor: boolean;
  /** True if user only has view permissions */
  isViewer: boolean;
  /** Alias for isEditor - true if user can modify data */
  canEdit: boolean;
}

/**
 * useAuthState Hook
 *
 * Central hook for managing authentication state throughout the application.
 * Supports Firebase auth plus anonymous signature-mode access.
 * Firebase connection status is monitored to enable/disable sync features.
 *
 * @returns Authentication state, user info, role flags, and auth actions
 */
export const useAuthState = (): UseAuthStateReturn => {
  const [e2eBootstrapUser] = useState<AuthUser | null>(() => getE2EBootstrapUser());
  const [initializesUnauthenticated] = useState(
    () => !e2eBootstrapUser && shouldInitializeAsUnauthenticated()
  );
  const [sessionState, setRawSessionState] = useState<AuthSessionState>(() => {
    if (e2eBootstrapUser) {
      return createAuthenticatingAuthSessionState();
    }

    return initializesUnauthenticated
      ? createUnauthenticatedAuthSessionState()
      : createAuthenticatingAuthSessionState();
  });
  const admissionRevision = useRef(0);
  // Logout clears the census cache. An account admitted over another one without that logout
  // (Firebase hands over a different user) must not open on the previous person's census.
  const admittedOwnerKey = useRef<string | null>(null);
  // The ref holds the last state this hook set, so a second update before the
  // re-render already sees the first one.
  const sessionStateRef = useRef(sessionState);
  const setSessionState = useCallback((update: SetStateAction<AuthSessionState>) => {
    const commit = (state: AuthSessionState) => {
      sessionStateRef.current = state;
      setRawSessionState(state);
    };
    const next = typeof update === 'function' ? update(sessionStateRef.current) : update;
    const revision = ++admissionRevision.current;
    if (next.status !== 'authorized') {
      commit(next);
      return;
    }
    const ownerKey = sessionScopedStorageService.resolveSessionOwnerKey(next.user.uid)!;
    const role = next.user.role ?? 'viewer';
    const trySyncFastPath = Object.prototype.hasOwnProperty.call(
      sessionScopedStorageService,
      'tryReconcileSameSessionOwnerSync'
    )
      ? sessionScopedStorageService.tryReconcileSameSessionOwnerSync
      : undefined;
    if (
      typeof trySyncFastPath === 'function' &&
      (!admittedOwnerKey.current || admittedOwnerKey.current === ownerKey) &&
      trySyncFastPath(ownerKey, role)
    ) {
      admittedOwnerKey.current = ownerKey;
      commit(next);
      return;
    }
    if (sessionStateRef.current.status !== 'authenticating') {
      commit(createAuthenticatingAuthSessionState());
    }
    void Promise.resolve(
      sessionScopedStorageService.reconcileAuthorizedSessionOwner(ownerKey, role)
    )
      .then(() => {
        // After the admission: the session generation has changed, so a late answer to the
        // previous person's edit can no longer write what this clears.
        if (admittedOwnerKey.current && admittedOwnerKey.current !== ownerKey) clearQueryCache();
        admittedOwnerKey.current = ownerKey;
        if (revision === admissionRevision.current) commit(next);
      })
      .catch(() => {
        if (revision === admissionRevision.current)
          commit(
            createAuthErrorSessionState({
              code: 'auth/session-storage-cleanup-failed',
              message: 'No se pudo preparar el almacenamiento de la sesión. Reintenta el ingreso.',
              retryable: true,
            })
          );
      });
  }, []);
  useEffect(
    () => () => {
      admissionRevision.current += 1;
    },
    []
  );
  const currentUser = getAuthSessionStateUser(sessionState);
  const [authLoading, setAuthLoading] = useState(!initializesUnauthenticated);
  const isOnline = useOnlineStatus();
  const closeSession = useCallback(
    (reason?: 'manual' | 'automatic') =>
      createHandleLogout(currentUser, signOut, setSessionState)(reason),
    [currentUser, setSessionState]
  );
  const closeSessionRef = useLatestRef(closeSession);
  const { handleLogout, logoutPrompt } = useNursingHandoffLogout(currentUser, closeSession);
  const isFirebaseConnected = useFirebaseConnectionStatus(
    currentUser,
    isOnline,
    hasActiveFirebaseSession
  );

  // El listener de auth no conoce el estado vigente: la preservación de la razón
  // de «unauthorized» se decide aquí, con el estado previo a mano. Memoizado:
  // el bootstrap lo usa como dependencia y una identidad nueva por render lo
  // re-suscribía en bucle (OOM en tests).
  const setSessionStatePreservingUnauthorizedReason = useCallback(
    (next: AuthSessionState) => {
      if (next.status === 'unauthorized' && sessionStateRef.current.status === 'authorized') {
        void closeSessionRef.current('automatic');
      }
      setSessionState(
        shouldPreserveUnauthorizedSessionReason(sessionStateRef.current, next)
          ? sessionStateRef.current
          : next
      );
    },
    [closeSessionRef, setSessionState]
  );
  useInactivityLogout(currentUser, handleLogout);
  useNursingSessionMonitor(sessionState.status === 'authorized' ? currentUser : null, handleLogout);
  useAuditConnectionTracker(
    sessionState.status === 'authorized' && !e2eBootstrapUser ? currentUser : null
  );
  useLogoutAuditPreload(sessionState.status === 'authorized' ? currentUser?.uid : undefined);
  // Solo para sesiones plenamente autorizadas con Firebase Auth real: la firma
  // anónima (signature mode) no tiene rol efectivo en las reglas y el usuario
  // de bootstrap E2E no tiene sesión Firebase — en ambos casos las lecturas
  // básicas se deniegan por diseño, no por una sesión perdida.
  // Se pasa closeSession (síncrono antes de su primer await) y no handleLogout:
  // una sesión sin permisos ya no puede enviar una entrega de turno y el cache
  // clínico debe vaciarse antes de mostrar la pantalla de acceso.
  useSessionPermissionGuard(
    sessionState.status === 'authorized' && !e2eBootstrapUser ? currentUser : null,
    closeSession,
    setSessionState
  );
  useResolvedAuthBootstrap({
    e2eBootstrapUser,
    resolveRedirectAuthSessionOutcome: executeRedirectAuthResolution,
    resolveCurrentAuthSessionOutcome: executeResolvedCurrentAuthSessionState,
    onAuthSessionStateChange,
    setSessionState: setSessionStatePreservingUnauthorizedReason,
    setAuthLoading,
  });

  // Keep auth-derived operational flags behind the shared normalizer so the hook
  // and the context stay aligned on the same semantics.
  const operationalState = useMemo<NormalizedAuthOperationalState>(
    () =>
      resolveNormalizedAuthOperationalState({
        sessionState,
        authLoading: authLoading || sessionState.status === 'authenticating',
        isFirebaseConnected,
        isOnline,
        handleLogout,
      }),
    [sessionState, authLoading, isFirebaseConnected, isOnline, handleLogout]
  );

  // Cross-tab: react to logout/session events from other tabs
  useEffect(() => {
    const cleanup = onAuthChannelMessage(message => {
      if (message.type === 'LOGOUT') {
        // This tab shows the login form at once; a sign-in there waits for this logout.
        const finishLogout = beginPendingLogout();
        // If this tab currently displays an authorized session matching this logout's
        // generation, unmount PHI and drop in-memory caches synchronously in 1 frame
        // instead of waiting for the initiating tab to release the Web Lock.
        const matchesCurrentAuthorizedSession =
          sessionStateRef.current.status === 'authorized' &&
          matchesActiveSessionGeneration(message.generation);
        if (matchesCurrentAuthorizedSession) {
          clearQueryCache();
          clearCachedUserAvatarProfiles();
          clearConfirmedAuthRole();
          setSessionState(createUnauthenticatedAuthSessionState());
          resetLocationToLoginRoute();
        }
        // Session-scoped Firebase persistence is local to this tab. Clearing
        // browser keys is not enough because Firebase can retain currentUser
        // in memory and emit it again; sign out locally without rebroadcasting.
        void sessionScopedStorageService
          .clearSessionScopedClientState(
            message.reason,
            async () => {
              clearQueryCache();
              clearCachedUserAvatarProfiles();
              clearConfirmedAuthRole();
              setSessionState(createUnauthenticatedAuthSessionState());
              resetLocationToLoginRoute();
              clearRecentAuthenticatedSessionHint();
              clearPersistedFirebaseAuthState();
              if (message.reason === 'manual') markRecentManualLogout();
              await flushPendingAuditEventsBeforeSignOut();
              try {
                await signOut();
              } finally {
                clearPersistedFirebaseAuthState();
              }
            },
            message.generation
          )
          .catch(() => undefined)
          .finally(finishLogout);
        // Drop this tab's own persisted auth copy too: with session-scoped
        // Firebase persistence the initiating tab's signOut cannot reach it,
        // so a refresh here would otherwise restore the closed session.
      }
    });
    return cleanup;
  }, [setSessionState]);

  return {
    sessionState: operationalState.sessionState,
    currentUser: operationalState.currentUser,
    authorizedUser: operationalState.authorizedUser,
    authLoading: operationalState.authLoading,
    isFirebaseConnected: operationalState.isFirebaseConnected,
    remoteSyncStatus: operationalState.remoteSyncStatus,
    remoteSyncState: operationalState.remoteSyncState,
    authRuntime: operationalState.authRuntime,
    handleLogout,
    logoutPrompt,
    role: operationalState.role,
    isEditor: operationalState.isEditor,
    isViewer: operationalState.isViewer,
    canEdit: operationalState.isEditor,
  };
};
