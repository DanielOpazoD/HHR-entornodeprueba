/**
 * Batched wound-care photo count store and provider.
 *
 * Replaces per-row Firestore reads, 5-minute intervals, and `visibilitychange` listeners in the
 * handoff table with a single batched `countByEpisodeKeys` reader, one timer, and one visibility
 * listener. Consumers subscribe per-episode via `useSyncExternalStore`, so refreshing one bed
 * after closing its modal never re-renders sibling rows.
 */

import React, { createContext, useEffect, useMemo, useRef, useState } from 'react';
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
  const versions = new Map<string, symbol>();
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

    hasReady(episodeKey: string) {
      return states.get(episodeKey)?.status === 'ready';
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
      const version = Symbol();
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
  const lastReadAtRef = useRef<number | null>(null);

  const normalizedKey = useMemo(() => {
    const uniqueSorted = Array.from(
      new Set(episodeKeys.map(key => key.trim()).filter(Boolean))
    ).sort();
    return uniqueSorted.join('\0');
  }, [episodeKeys]);

  useEffect(() => () => store.pruneToActiveKeys(new Set()), [store]);

  useEffect(() => {
    const activeKeys = normalizedKey ? normalizedKey.split('\0') : [];
    store.pruneToActiveKeys(new Set(activeKeys));
    if (activeKeys.length === 0) return;

    let pending = false;

    const fetchBatch = () => {
      if (
        pending ||
        document.visibilityState === 'hidden' ||
        (typeof navigator !== 'undefined' && navigator.onLine === false)
      ) {
        return;
      }
      pending = true;
      lastReadAtRef.current = Date.now();
      void store.refresh(activeKeys).finally(() => {
        pending = false;
      });
    };

    const refreshIfStale = () => {
      if (
        lastReadAtRef.current === null ||
        Date.now() - lastReadAtRef.current >= WOUND_CARE_PHOTO_RETURN_REFRESH_AFTER_MS
      ) {
        fetchBatch();
      }
    };

    if (activeKeys.some(key => !store.hasReady(key))) {
      lastReadAtRef.current = null;
      fetchBatch();
    }

    const interval = setInterval(fetchBatch, WOUND_CARE_PHOTO_POLL_INTERVAL_MS);
    document.addEventListener('visibilitychange', refreshIfStale);
    window.addEventListener('online', refreshIfStale);

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', refreshIfStale);
      window.removeEventListener('online', refreshIfStale);
    };
  }, [normalizedKey, store]);

  return (
    <WoundCarePhotoCountContext.Provider value={store}>
      {children}
    </WoundCarePhotoCountContext.Provider>
  );
};
