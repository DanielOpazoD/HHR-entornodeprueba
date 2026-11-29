import React from 'react';
import { useDateNavigation } from '@/hooks/useDateNavigation';
import { useVersionCheck } from '@/app-shell/bootstrap/useVersionCheck';
import { useStalenessGuard } from '@/hooks/useStalenessGuard';
import type { UseDateNavigationReturn } from '@/hooks/useDateNavigation';
import { useStorageMigration } from '@/hooks/useStorageMigration';
import { hasRecentAuthenticatedSessionHint } from '@/services/auth/authStorageHints';
import { useAuth, type AuthContextType } from '@/context/AuthContext';

export type AppBootstrapState =
  | {
      status: 'loading';
      phase: 'bootstrapping' | 'rehydrating';
      auth: AuthContextType;
      /** The census day selection, kept while a session is admitted so the header shows it. */
      dateNav: UseDateNavigationReturn;
    }
  | {
      status: 'unauthenticated';
      phase: 'unauthenticated' | 'local_only';
      auth: AuthContextType;
    }
  | {
      status: 'authenticated';
      phase: 'authenticated';
      auth: AuthContextType;
      dateNav: UseDateNavigationReturn;
    };

interface BuildAppBootstrapStateParams {
  auth: AuthContextType;
  dateNav: UseDateNavigationReturn;
  hasRecentAuthenticatedSessionHint?: boolean;
}

const resolveAppLoadingPhase = (auth: AuthContextType): 'bootstrapping' | 'rehydrating' => {
  if (
    auth.sessionState.status === 'authenticating' ||
    auth.isFirebaseConnected ||
    auth.remoteSyncState.reason === 'auth_connecting'
  ) {
    return 'rehydrating';
  }

  return 'bootstrapping';
};

const resolveAppUnauthenticatedPhase = (auth: AuthContextType): 'unauthenticated' | 'local_only' =>
  auth.remoteSyncState.mode === 'local_only' ? 'local_only' : 'unauthenticated';

const shouldKeepSameTabRefreshRehydrating = ({
  auth,
  hasRecentAuthenticatedSessionHint,
}: Pick<BuildAppBootstrapStateParams, 'auth' | 'hasRecentAuthenticatedSessionHint'>): boolean =>
  !auth.isLoading &&
  !auth.isAuthenticated &&
  auth.sessionState.status === 'unauthenticated' &&
  Boolean(hasRecentAuthenticatedSessionHint) &&
  auth.authRuntime.bootstrapPending;

export const buildAppBootstrapState = ({
  auth,
  dateNav,
  hasRecentAuthenticatedSessionHint = false,
}: BuildAppBootstrapStateParams): AppBootstrapState => {
  if (
    auth.isLoading ||
    shouldKeepSameTabRefreshRehydrating({
      auth,
      hasRecentAuthenticatedSessionHint,
    })
  ) {
    return {
      status: 'loading',
      phase: auth.isLoading ? resolveAppLoadingPhase(auth) : 'rehydrating',
      auth,
      dateNav,
    };
  }

  if (!auth.isAuthenticated) {
    return {
      status: 'unauthenticated',
      phase: resolveAppUnauthenticatedPhase(auth),
      auth,
    };
  }

  return {
    status: 'authenticated',
    phase: 'authenticated',
    auth,
    dateNav,
  };
};

export const useAppBootstrapState = (openingDay: string): AppBootstrapState => {
  const auth = useAuth();
  const recentAuthenticatedSessionHint = hasRecentAuthenticatedSessionHint();

  useStorageMigration({ enabled: !auth.isLoading && auth.isAuthenticated });
  useVersionCheck();
  useStalenessGuard();

  const dateNav = useDateNavigation(openingDay);

  return React.useMemo<AppBootstrapState>(
    () =>
      buildAppBootstrapState({
        auth,
        dateNav,
        hasRecentAuthenticatedSessionHint: recentAuthenticatedSessionHint,
      }),
    [auth, dateNav, recentAuthenticatedSessionHint]
  );
};
