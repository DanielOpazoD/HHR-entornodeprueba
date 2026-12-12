import { useEffect, useState } from 'react';
import { createCachedRuntimeLoader } from '@/services/runtime/createCachedRuntimeLoader';

// Cache only the component code. A failed import belongs to that opening and
// must not poison the next attempt. Render directly when ready, without the
// Suspense reveal delay. undefined means pending, null delegates to recovery.
export const createComponentLoader = <T>(resolve: () => Promise<T>) => {
  let resolved: T | undefined;
  const load = createCachedRuntimeLoader(async () => {
    resolved = await resolve();
    return { default: resolved };
  });

  const useLoaded = (enabled = true) => {
    const [component, setComponent] = useState<T | null | undefined>(() => resolved);
    useEffect(() => {
      if (!enabled || component !== undefined) return;
      let active = true;
      void load().then(
        module => {
          if (active) setComponent(() => module.default);
        },
        () => {
          if (active) setComponent(null);
        }
      );
      return () => {
        active = false;
      };
    }, [component, enabled]);
    return component;
  };
  return { load, useLoaded };
};
