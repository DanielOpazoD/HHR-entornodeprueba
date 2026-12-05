import { useEffect, useSyncExternalStore } from 'react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { resolveInitialModuleFromLocation } from '@/hooks/controllers/appStateNavigationController';
import { createCachedRuntimeLoader } from '@/services/runtime/createCachedRuntimeLoader';
import { createScopedLogger } from '@/services/utils/loggerScope';
import { loadCensusRouteView } from '@/app-shell/routing/censusRouteLoader';

type LoadRuntime = () => Promise<unknown>;
type AuthenticatedAppShellComponent =
  typeof import('@/app-shell/runtime/AuthenticatedAppShell').AuthenticatedAppShell;

// Holds the resolved shell component so App.tsx can mount it directly without
// entering a <Suspense> fallback (React 19 holds revealed Suspense content back 300 ms).
// `null` signals load failure so App.tsx falls back to LazyAuthenticatedAppShell
// and preserves chunk-load offline retry / recovery UI.
let loadedAuthenticatedShell: AuthenticatedAppShellComponent | null | undefined;
const shellListeners = new Set<() => void>();
const notifyShellListeners = () => shellListeners.forEach(listener => listener());
const subscribeShell = (listener: () => void) => {
  shellListeners.add(listener);
  return () => {
    shellListeners.delete(listener);
  };
};

const loadAuthenticatedShell = createCachedRuntimeLoader(() =>
  import('@/app-shell/runtime/AuthenticatedAppShell').then(module => {
    loadedAuthenticatedShell = module.AuthenticatedAppShell;
    notifyShellListeners();
    return { default: module.AuthenticatedAppShell };
  })
);

export const LazyAuthenticatedAppShell = lazyWithRetry(loadAuthenticatedShell);

export const useLoadedAuthenticatedAppShell = (
  enabled = true
): AuthenticatedAppShellComponent | null | undefined => {
  const loaded = useSyncExternalStore(
    subscribeShell,
    () => loadedAuthenticatedShell,
    () => undefined
  );

  useEffect(() => {
    if (!enabled || loaded !== undefined) {
      return;
    }
    void loadAuthenticatedShell().catch(() => {
      if (loadedAuthenticatedShell === undefined) {
        loadedAuthenticatedShell = null;
        notifyShellListeners();
      }
    });
  }, [enabled, loaded]);

  return loaded;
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

export const preloadPostLoginRoute = (
  loadReadPath?: LoadRuntime,
  warmFirestore?: LoadRuntime
): void => {
  const { pathname, search } = window.location;
  void preloadAuthenticatedRoute({ pathname, search, loadReadPath, warmFirestore }).catch(() => {
    logger.info('Authenticated route preload deferred until it is needed');
  });
};
