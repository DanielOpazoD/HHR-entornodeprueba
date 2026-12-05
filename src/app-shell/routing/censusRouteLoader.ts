import { useEffect, useSyncExternalStore } from 'react';
import { createCachedRuntimeLoader } from '@/services/runtime/createCachedRuntimeLoader';

type CensusRouteViewComponent = typeof import('./CensusRouteView').CensusRouteView;

// Holds the resolved census route component so CensusView can render a plain
// loading placeholder while its chunk arrives and commit immediately on arrival,
// avoiding React 19's 300 ms Suspense fallback reveal throttle. `null` indicates
// a load failure so CensusView delegates back to lazyWithRetry chunk recovery.
let loadedCensusRouteView: CensusRouteViewComponent | null | undefined;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const loadCensusRouteView = createCachedRuntimeLoader(() =>
  import('./CensusRouteView').then(module => {
    loadedCensusRouteView = module.CensusRouteView;
    notify();
    return { default: module.CensusRouteView };
  })
);

export const useLoadedCensusRouteView = (): CensusRouteViewComponent | null | undefined => {
  const loaded = useSyncExternalStore(
    subscribe,
    () => loadedCensusRouteView,
    () => undefined
  );

  useEffect(() => {
    if (loaded !== undefined) {
      return;
    }
    void loadCensusRouteView().catch(() => {
      if (loadedCensusRouteView === undefined) {
        loadedCensusRouteView = null;
        notify();
      }
    });
  }, [loaded]);

  return loaded;
};
