import { useEffect, useSyncExternalStore } from 'react';
import { createCachedRuntimeLoader } from '@/services/runtime/createCachedRuntimeLoader';

// Render as soon as the module arrives, without React's Suspense reveal delay.
// undefined = loading, null = delegate recovery to lazyWithRetry.
export const createRouteLoader = <T>(resolve: () => Promise<T>) => {
  let current: T | null | undefined;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const publish = (value: T | null) => {
    current = value;
    listeners.forEach(listener => listener());
  };
  const load = createCachedRuntimeLoader(async () => {
    const component = await resolve();
    publish(component);
    return { default: component };
  });
  const useLoaded = (enabled = true) => {
    const loaded = useSyncExternalStore(
      subscribe,
      () => current,
      () => undefined
    );
    useEffect(() => {
      if (!enabled || loaded !== undefined) return;
      void load().catch(() => {
        if (current === undefined) publish(null);
      });
    }, [enabled, loaded]);
    return loaded;
  };
  return { load, useLoaded };
};
