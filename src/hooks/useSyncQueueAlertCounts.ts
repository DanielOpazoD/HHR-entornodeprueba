import { useEffect, useState } from 'react';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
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
  const epoch = useSessionEpoch();
  const [snapshot, setSnapshot] = useState({ epoch, counts: EMPTY_COUNTS });

  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || typeof document === 'undefined') return;

    let cancelled = false;
    let inFlight = false;
    let pending = false;

    const refresh = async () => {
      if (cancelled || document.visibilityState === 'hidden') return;
      // A notification during the indexed read may describe a newer commit.
      if (inFlight) {
        pending = true;
        return;
      }
      inFlight = true;
      try {
        const { getSyncQueueAlertCounts } = await import('@/services/storage/sync');
        if (cancelled) return;
        const counts = await getSyncQueueAlertCounts();
        if (cancelled) return;
        setSnapshot(prev =>
          prev.epoch === epoch &&
          prev.counts.failed === counts.failed &&
          prev.counts.conflict === counts.conflict
            ? prev
            : { epoch, counts }
        );
      } catch {
        // Best-effort read; never interrupt clinical UI.
      } finally {
        inFlight = false;
        if (pending) {
          pending = false;
          void refresh();
        }
      }
    };

    const requestRefresh = () => void refresh();
    requestRefresh();
    const unsubscribeBroadcast = onSyncBroadcastMessage(requestRefresh);
    window.addEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, requestRefresh);
    document.addEventListener('visibilitychange', requestRefresh);
    const intervalId = setInterval(requestRefresh, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      unsubscribeBroadcast();
      window.removeEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, requestRefresh);
      document.removeEventListener('visibilitychange', requestRefresh);
      clearInterval(intervalId);
    };
  }, [enabled, epoch]);

  return enabled && snapshot.epoch === epoch ? snapshot.counts : EMPTY_COUNTS;
};
