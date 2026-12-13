import { useCallback, useContext, useEffect, useRef, useSyncExternalStore } from 'react';
import {
  IDLE_PHOTO_COUNT_STATE,
  WoundCarePhotoCountContext,
  type WoundCarePhotoCountState,
} from './WoundCarePhotoCountContext';

export type { WoundCarePhotoCountState };

const NOOP_UNSUBSCRIBE = () => {};
const GET_IDLE_STATE = () => IDLE_PHOTO_COUNT_STATE;

export const useWoundCarePhotoCount = (
  episodeKey: string | undefined,
  refreshToken = 0
): WoundCarePhotoCountState => {
  const batchStore = useContext(WoundCarePhotoCountContext);

  const subscribeBatched = useCallback(
    (listener: () => void) =>
      batchStore ? batchStore.subscribe(episodeKey, listener) : NOOP_UNSUBSCRIBE,
    [batchStore, episodeKey]
  );

  const getBatchedSnapshot = useCallback(
    () => (batchStore ? batchStore.getSnapshot(episodeKey) : IDLE_PHOTO_COUNT_STATE),
    [batchStore, episodeKey]
  );

  const batchedState = useSyncExternalStore(subscribeBatched, getBatchedSnapshot, GET_IDLE_STATE);

  const lastRefreshRef = useRef<{ episodeKey: string | undefined; token: number }>({
    episodeKey,
    token: refreshToken,
  });

  useEffect(() => {
    const previous = lastRefreshRef.current;
    lastRefreshRef.current = { episodeKey, token: refreshToken };
    if (
      batchStore &&
      episodeKey &&
      previous.episodeKey === episodeKey &&
      previous.token !== refreshToken
    ) {
      void batchStore.refresh([episodeKey]);
    }
  }, [batchStore, episodeKey, refreshToken]);

  return batchedState;
};
