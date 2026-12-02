import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { resolveInitialModuleFromLocation } from '@/hooks/controllers/appStateNavigationController';
import { createCachedRuntimeLoader } from '@/services/runtime/createCachedRuntimeLoader';
import { createScopedLogger } from '@/services/utils/loggerScope';
import { loadCensusRouteView } from '@/views/censusRouteLoader';

type LoadRuntime = () => Promise<unknown>;

const loadAuthenticatedShell = createCachedRuntimeLoader(() =>
  import('@/app-shell/runtime/AuthenticatedAppShell').then(module => ({
    default: module.AuthenticatedAppShell,
  }))
);

export const LazyAuthenticatedAppShell = lazyWithRetry(loadAuthenticatedShell);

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
