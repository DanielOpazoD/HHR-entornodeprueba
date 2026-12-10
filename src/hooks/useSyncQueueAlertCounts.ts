import { useEffect, useState } from 'react';
import { DAILY_RECORD_STORE_CHANGED_EVENT } from '@/services/storage/indexeddb/indexedDbRecordEvents';
import { onSyncBroadcastMessage } from '@/services/storage/sync/syncBroadcastChannel';

export interface SyncQueueAlertCounts {
  failed: number;
  conflict: number;
}

const EMPTY_COUNTS: SyncQueueAlertCounts = { failed: 0, conflict: 0 };
// Alerts refresh immediately on store/broadcast/visibility events; polling is only a safety net.
const POLL_INTERVAL_MS = 30_000;

export const useSyncQueueAlertCounts = (enabled = true): SyncQueueAlertCounts => {
  const [counts, setCounts] = useState<SyncQueueAlertCounts>(EMPTY_COUNTS);

  useEffect(() => {
    if (!enabled) {
      return () => undefined;
    }

    let cancelled = false;
    let inFlight = false;

    const refresh = async () => {
      if (cancelled || inFlight) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      inFlight = true;
      try {
        const { getSyncQueueAlertCounts } = await import('@/services/storage/sync');
        const stats = await getSyncQueueAlertCounts();
        if (cancelled) return;
        setCounts(prev =>
          prev.failed === stats.failed && prev.conflict === stats.conflict
            ? prev
            : { failed: stats.failed, conflict: stats.conflict }
        );
      } catch {
        // Best-effort read; never interrupt clinical UI.
      } finally {
        inFlight = false;
      }
    };

    void refresh();
    const unsubscribeBroadcast = onSyncBroadcastMessage(() => {
      void refresh();
    });
    const handleStoreChanged = () => {
      void refresh();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'hidden') {
        void refresh();
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, handleStoreChanged);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    const intervalId = setInterval(() => {
      void refresh();
    }, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      unsubscribeBroadcast();
      if (typeof window !== 'undefined') {
        window.removeEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, handleStoreChanged);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      clearInterval(intervalId);
    };
  }, [enabled]);

  return enabled ? counts : EMPTY_COUNTS;
};
