/**
 * Batched wound-care photo count store and provider.
 *
 * Replaces per-row Firestore reads, 5-minute intervals, and `visibilitychange` listeners in the
 * handoff table with a single batched `countByEpisodeKeys` reader, one timer, and one visibility
 * listener. Consumers subscribe per-episode via `useSyncExternalStore`, so refreshing one bed
 * after closing its modal never re-renders sibling rows.
 */

import React, { createContext, useEffect, useEffectEvent, useMemo, useState } from 'react';
import { logger } from '@/services/utils/loggerService';

const WOUND_CARE_PHOTO_POLL_INTERVAL_MS = 5 * 60_000;
const WOUND_CARE_PHOTO_RETURN_REFRESH_AFTER_MS = 60_000;

type ActivePhotoCountState =
  | { status: 'ready'; count: number }
  | { status: 'loading' | 'unavailable'; previousCount: number | null };

export type WoundCarePhotoCountState = { status: 'idle' } | ActivePhotoCountState;

export const IDLE_PHOTO_COUNT_STATE: WoundCarePhotoCountState = Object.freeze({ status: 'idle' });
const INITIAL_LOADING_PHOTO_COUNT_STATE: ActivePhotoCountState = Object.freeze({
  status: 'loading',
  previousCount: null,
});

const extractPreviousPhotoCount = (state: ActivePhotoCountState | undefined): number | null => {
  if (!state) return null;
  return state.status === 'ready' ? state.count : state.previousCount;
};

const isSameActiveState = (
  current: ActivePhotoCountState | undefined,
  next: ActivePhotoCountState
): boolean => {
  if (!current || current.status !== next.status) return false;
  if (current.status === 'ready' && next.status === 'ready') {
    return current.count === next.count;
  }
  if (current.status !== 'ready' && next.status !== 'ready') {
    return current.previousCount === next.previousCount;
  }
  return false;
};

const createWoundCarePhotoCountStore = () => {
  const loadRepository = () => import('@/features/wound-care/services/WoundCarePhotoRepository');
  let repository: ReturnType<typeof loadRepository> | undefined;
  const states = new Map<string, ActivePhotoCountState>();
  const versions = new Map<string, { started: number }>();
  const listenersByEpisode = new Map<string, Set<() => void>>();

  const notifyEpisode = (episodeKey: string) => {
    const listeners = listenersByEpisode.get(episodeKey);
    if (!listeners) return;
    for (const listener of listeners) {
      listener();
    }
  };

  const setEpisodeState = (episodeKey: string, next: ActivePhotoCountState) => {
    if (isSameActiveState(states.get(episodeKey), next)) return;
    states.set(episodeKey, next);
    notifyEpisode(episodeKey);
  };

  return {
    subscribe(episodeKey: string | undefined, listener: () => void) {
      if (!episodeKey) return () => {};
      let listeners = listenersByEpisode.get(episodeKey);
      if (!listeners) {
        listeners = new Set();
        listenersByEpisode.set(episodeKey, listeners);
      }
      listeners.add(listener);
      return () => {
        listeners?.delete(listener);
        if (listeners?.size === 0) {
          listenersByEpisode.delete(episodeKey);
        }
      };
    },

    getSnapshot(episodeKey: string | undefined): WoundCarePhotoCountState {
      if (!episodeKey) return IDLE_PHOTO_COUNT_STATE;
      return states.get(episodeKey) ?? INITIAL_LOADING_PHOTO_COUNT_STATE;
    },

    needsRead(key: string, age: number) {
      if (states.get(key)?.status === 'loading') return false;
      const last = versions.get(key);
      return !last || Date.now() - last.started >= age;
    },

    pruneToActiveKeys(activeKeys: ReadonlySet<string>) {
      for (const key of Array.from(states.keys())) {
        if (!activeKeys.has(key)) {
          states.delete(key);
          versions.delete(key);
        }
      }
    },

    // A targeted refresh and a full round share one reader. The newest request wins per
    // episode, even when a bed leaves and returns before a previous response arrives.
    async refresh(keys: readonly string[]) {
      const version = { started: Date.now() };
      const current = (key: string) => versions.get(key) === version;
      for (const key of keys) {
        versions.set(key, version);
        setEpisodeState(key, {
          status: 'loading',
          previousCount: extractPreviousPhotoCount(states.get(key)),
        });
      }
      try {
        repository ??= loadRepository().catch(error => {
          repository = undefined;
          throw error;
        });
        const { WoundCarePhotoRepository } = await repository;
        const active = keys.filter(current);
        if (!active.length) return;
        const counts = await WoundCarePhotoRepository.countByEpisodeKeys(active);
        for (const key of active) {
          if (current(key)) setEpisodeState(key, { status: 'ready', count: counts[key] ?? 0 });
        }
      } catch (error) {
        if (!keys.some(current)) return;
        for (const key of keys) {
          if (current(key))
            setEpisodeState(key, {
              status: 'unavailable',
              previousCount: extractPreviousPhotoCount(states.get(key)),
            });
        }
        logger.warn('Failed to refresh wound-care photo counts', error);
      }
    },
  };
};

type WoundCarePhotoCountStore = ReturnType<typeof createWoundCarePhotoCountStore>;
export const WoundCarePhotoCountContext = createContext<WoundCarePhotoCountStore | null>(null);

interface WoundCarePhotoCountProviderProps {
  episodeKeys: readonly string[];
  children?: React.ReactNode;
}

export const WoundCarePhotoCountProvider: React.FC<WoundCarePhotoCountProviderProps> = ({
  episodeKeys,
  children,
}) => {
  const [store] = useState<WoundCarePhotoCountStore>(() => createWoundCarePhotoCountStore());
  const activeKeysSignature = Array.from(
    new Set(episodeKeys.map(key => key.trim()).filter(Boolean))
  )
    .sort()
    .join('\u0000');
  const activeKeys = useMemo(
    () => (activeKeysSignature ? activeKeysSignature.split('\u0000') : []),
    [activeKeysSignature]
  );
  const enabled = activeKeys.length > 0;

  const fetchDue = useEffectEvent((age: number) => {
    if (document.visibilityState === 'hidden' || navigator.onLine === false) return;
    const due = activeKeys.filter(key => store.needsRead(key, age));
    if (due.length) void store.refresh(due);
  });

  useEffect(() => () => store.pruneToActiveKeys(new Set()), [store]);

  useEffect(() => {
    store.pruneToActiveKeys(new Set(activeKeys));
    fetchDue(Infinity); // Only episodes without a previous read.
  }, [activeKeys, store]);

  // Changes to the bed list must not postpone the regular round.
  useEffect(() => {
    if (!enabled) return;
    const refreshIfStale = () => fetchDue(WOUND_CARE_PHOTO_RETURN_REFRESH_AFTER_MS);
    const interval = setInterval(() => fetchDue(0), WOUND_CARE_PHOTO_POLL_INTERVAL_MS);
    document.addEventListener('visibilitychange', refreshIfStale);
    window.addEventListener('online', refreshIfStale);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', refreshIfStale);
      window.removeEventListener('online', refreshIfStale);
    };
  }, [enabled]);

  return (
    <WoundCarePhotoCountContext.Provider value={store}>
      {children}
    </WoundCarePhotoCountContext.Provider>
  );
};
