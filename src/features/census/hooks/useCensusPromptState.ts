import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  readPreviousCensus,
  type CensusCopySource,
  type PreviousCensusRead,
} from '@/features/census/hooks/censusPromptController';
import { useRepositories } from '@/context/RepositoryContext';
import {
  DAILY_RECORD_STORE_CHANGED_EVENT,
  type DailyRecordStoreChangedEventDetail,
  isDailyRecordStoreChangeRelevantToCensusPrompt,
} from '@/services/storage/indexeddb/indexedDbRecordEvents';

export const useCensusPromptState = (
  currentDateString: string,
  enabled = true
): CensusCopySource => {
  const { dailyRecord } = useRepositories();
  const [reloadVersion, setReloadVersion] = useState(0);
  const retry = useCallback(() => setReloadVersion(version => version + 1), []);
  // A different day, a new demand interval or a retry cannot reuse an earlier answer.
  const scope = useMemo(
    () => ({ currentDateString, enabled, reloadVersion }),
    [currentDateString, enabled, reloadVersion]
  );
  const [loaded, setLoaded] = useState<{ scope: typeof scope; state: PreviousCensusRead } | null>(
    null
  );

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
      return;
    }

    const handleStoreChanged = (event: Event) => {
      const detail = (event as CustomEvent<DailyRecordStoreChangedEventDetail>).detail;
      if (!isDailyRecordStoreChangeRelevantToCensusPrompt(detail, currentDateString)) {
        return;
      }

      retry();
    };

    window.addEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, handleStoreChanged);
    return () => window.removeEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, handleStoreChanged);
  }, [currentDateString, enabled, retry]);

  useEffect(() => {
    if (!scope.enabled) return;
    let disposed = false;
    void readPreviousCensus(scope.currentDateString, dailyRecord).then(state => {
      if (!disposed) setLoaded({ scope, state });
    });
    return () => {
      disposed = true;
    };
  }, [scope, dailyRecord]);

  if (loaded?.scope !== scope) return { status: 'loading' };
  return loaded.state.status === 'unavailable' ? { status: 'unavailable', retry } : loaded.state;
};
