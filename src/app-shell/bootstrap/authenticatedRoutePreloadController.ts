import { useEffect } from 'react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { resolveInitialModuleFromLocation } from '@/hooks/controllers/appStateNavigationController';
import { createComponentLoader } from '@/components/ui/createComponentLoader';
import { createScopedLogger } from '@/services/utils/loggerScope';
import { loadCensusRouteView } from '@/app-shell/routing/censusRouteLoader';

type LoadRuntime = () => Promise<unknown>;

const { load: loadAuthenticatedShell, useLoaded: useShell } = createComponentLoader(() =>
  import('@/app-shell/runtime/AuthenticatedAppShell').then(module => module.AuthenticatedAppShell)
);

export const LazyAuthenticatedAppShell = lazyWithRetry(loadAuthenticatedShell);

export const useLoadedAuthenticatedAppShell = (enabled = true) => {
  const shell = useShell(enabled);
  useEffect(() => {
    if (enabled && resolveInitialModuleFromLocation(window.location) === 'CENSUS') {
      void loadCensusRouteView().catch(logDeferredPreload);
    }
  }, [enabled]);
  return shell;
};

const logger = createScopedLogger('AuthenticatedRoutePreload');

export const preloadAuthenticatedRoute = ({
  pathname,
  search,
  loadShell = loadAuthenticatedShell,
  loadCensus = loadCensusRouteView,
  loadReadPath,
  warmFirestore,
}: {
  pathname: string;
  search: string;
  loadShell?: LoadRuntime;
  loadCensus?: LoadRuntime;
  loadReadPath?: LoadRuntime;
  warmFirestore?: LoadRuntime;
}): Promise<unknown> => {
  const shell = loadShell();
  const firestore = warmFirestore?.();
  if (resolveInitialModuleFromLocation({ pathname, search }) !== 'CENSUS') {
    return firestore ? Promise.all([shell, firestore]) : shell;
  }
  return Promise.all([shell, loadCensus(), loadReadPath?.(), firestore]);
};

const logDeferredPreload = () => {
  logger.info('Authenticated route preload deferred until it is needed');
};

export const preloadPostLoginRoute = (): void => {
  const { pathname, search } = window.location;
  void preloadAuthenticatedRoute({
    pathname,
    search,
    loadReadPath: () =>
      import('@/application/ports/dailyRecordPort').then(module =>
        module.preloadDailyRecordReadPath()
      ),
    warmFirestore: () =>
      import('@/services/firebase-runtime/firebaseConfig').then(module =>
        module.ensureFirestoreReady()
      ),
  }).catch(logDeferredPreload);
};
// Fetch code only. Credential checks and session cleanup still run in their original order.
export const preloadSignInRoute = (): void => {
  void import('firebase/functions').catch(logDeferredPreload);
  preloadPostLoginRoute();
  void import('@/services/session/sessionSyncQueuePreservation').catch(logDeferredPreload);
};
