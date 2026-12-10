import { useEffect, useState } from 'react';
import {
  isDatabaseInFallbackMode,
  subscribeDatabaseFallbackMode,
} from '@/services/storage/indexeddb/indexedDbCore';
import { shouldExposeDatabaseFallbackToUi } from '@/services/storage/indexeddb/indexedDbCoreSupport';
import { hasLocalRecordOverride } from '@/shared/runtime/localRuntimeOverrides';

interface UseDatabaseFallbackStatusOptions {
  enabled?: boolean;
}

const readDatabaseFallbackUiStatus = (): boolean =>
  shouldExposeDatabaseFallbackToUi({
    fallbackMode: isDatabaseInFallbackMode(),
    localOverrideActive: hasLocalRecordOverride(),
  });

/**
 * Event-driven subscription to IndexedDB fallback state.
 * Reacts immediately to persistence fallback transitions without background polling.
 */
export const useDatabaseFallbackStatus = (
  options: UseDatabaseFallbackStatusOptions = {}
): boolean => {
  const { enabled = true } = options;
  const [isFallback, setIsFallback] = useState(readDatabaseFallbackUiStatus);

  useEffect(() => {
    if (!enabled) return;

    const syncStatus = () => {
      setIsFallback(readDatabaseFallbackUiStatus());
    };

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      syncStatus();
    };

    syncStatus();
    const unsubscribe = subscribeDatabaseFallbackMode?.(syncStatus);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      unsubscribe?.();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [enabled]);

  return isFallback;
};
