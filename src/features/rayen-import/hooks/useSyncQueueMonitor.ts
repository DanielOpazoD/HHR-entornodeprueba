import { replaceEqualDeep } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getSyncQueueTelemetry, listRecentSyncQueueOperations } from '@/services/storage/sync';
import { DAILY_RECORD_STORE_CHANGED_EVENT } from '@/services/storage/indexeddb/indexedDbRecordEvents';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import {
  queueMountEvent,
  readQueueOnce,
  subscribeQueuePoll,
} from '@/hooks/useSyncQueueAlertCounts';
import { syncQueueMonitorLogger } from '@/hooks/hookLoggers';
import {
  buildSyncQueueStats,
  buildUnavailableSyncQueueStats,
  EMPTY_SYNC_QUEUE_STATS,
  hasSyncQueueIssues,
  type SyncQueueOperation,
  type SyncQueueStats,
} from '@/features/rayen-import/workflow/syncQueueMonitorController';

export const SYNC_QUEUE_POLL_INTERVAL_MS = 4000;

const isDocumentVisible = () =>
  typeof document === 'undefined' || document.visibilityState !== 'hidden';

interface UseSyncQueueMonitorOptions {
  enabled?: boolean;
  pollIntervalMs?: number;
  /** Zero keeps only counters and conflict alerts active. */
  operationLimit?: number;
}

export type { SyncQueueOperation, SyncQueueStats };

export const useSyncQueueMonitor = (
  options: UseSyncQueueMonitorOptions = {}
): {
  stats: SyncQueueStats;
  operations: SyncQueueOperation[];
  hasQueueIssues: boolean;
  refresh: () => Promise<void>;
} => {
  const {
    enabled = true,
    pollIntervalMs = SYNC_QUEUE_POLL_INTERVAL_MS,
    operationLimit = 5,
  } = options;
  const epoch = useSessionEpoch();
  const [snapshot, setSnapshot] = useState({
    epoch,
    stats: EMPTY_SYNC_QUEUE_STATS,
    operations: [] as SyncQueueOperation[],
  });
  const stats = snapshot.epoch === epoch ? snapshot.stats : EMPTY_SYNC_QUEUE_STATS;
  const operations = snapshot.epoch === epoch ? snapshot.operations : [];
  const [visible, setVisible] = useState(isDocumentVisible);
  const isMountedRef = useRef(true);
  const refreshRequestIdRef = useRef(0);
  const refreshAfterRead = useRef<Event | undefined>(undefined);
  const pendingRefreshIdRef = useRef<number | null>(null);

  useEffect(() => {
    // Re-armar en cada montaje: StrictMode monta→desmonta→remonta con los
    // MISMOS refs, y sin esta línea el false del cleanup quedaba pegado y el
    // monitor descartaba todos sus refresh para siempre (visto en vivo 01-09:
    // el chip de pendientes nunca salía del estado vacío en dev).
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(
    async function readQueue(event?: Event): Promise<void> {
      refreshAfterRead.current = undefined;
      const requestId = ++refreshRequestIdRef.current;
      pendingRefreshIdRef.current = requestId;

      try {
        const telemetry = readQueueOnce(event, getSyncQueueTelemetry);
        const [telemetryResult, operationsResult] = await Promise.allSettled([
          telemetry,
          operationLimit > 0 ? listRecentSyncQueueOperations(operationLimit) : [],
        ]);

        if (!isMountedRef.current || requestId !== pendingRefreshIdRef.current) {
          return;
        }

        const recentOperationsReadState =
          operationsResult.status === 'fulfilled' ? 'ok' : 'unavailable';

        if (telemetryResult.status === 'rejected') {
          syncQueueMonitorLogger.warn('Failed to refresh queue telemetry', telemetryResult.reason);
        }

        if (operationsResult.status === 'rejected') {
          syncQueueMonitorLogger.warn(
            'Failed to refresh recent queue operations',
            operationsResult.reason
          );
        }

        const nextStats =
          telemetryResult.status === 'fulfilled'
            ? buildSyncQueueStats(telemetryResult.value, recentOperationsReadState)
            : buildUnavailableSyncQueueStats(recentOperationsReadState);
        const nextOperations =
          operationsResult.status === 'fulfilled' ? operationsResult.value : [];
        const next = { epoch, stats: nextStats, operations: nextOperations };
        // Recovery can change without a new timestamp or status. Compare the whole
        // operational snapshot, never sharing a previous user's values.
        setSnapshot(prev => (prev.epoch === epoch ? replaceEqualDeep(prev, next) : next));
      } catch (error) {
        if (!isMountedRef.current || requestId !== pendingRefreshIdRef.current) {
          return;
        }

        syncQueueMonitorLogger.warn('Failed to refresh queue monitor', error);
      } finally {
        if (pendingRefreshIdRef.current === requestId) {
          pendingRefreshIdRef.current = null;
          if (refreshAfterRead.current && isMountedRef.current)
            void readQueue(refreshAfterRead.current);
        }
      }
    },
    [operationLimit, epoch]
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const syncVisibility = () => setVisible(isDocumentVisible());
    document.addEventListener('visibilitychange', syncVisibility);
    return () => document.removeEventListener('visibilitychange', syncVisibility);
  }, []);

  // A hidden tab shows nothing, so it stops scanning the queue every few seconds and
  // reads it again the moment it returns. Queue processing does not depend on this.
  useEffect(() => {
    if (!enabled || !visible) return;

    // This event includes changes from other tabs, forwarded by indexedDbRecordEvents.
    const requestRefresh = (event: Event) => {
      if (pendingRefreshIdRef.current !== null) refreshAfterRead.current = event;
      else void refresh(event);
    };
    requestRefresh(queueMountEvent());
    window.addEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, requestRefresh);
    return () => {
      window.removeEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, requestRefresh);
      pendingRefreshIdRef.current = null;
      refreshAfterRead.current = undefined;
    };
  }, [enabled, visible, refresh]);

  const hasQueueIssues = hasSyncQueueIssues(stats);
  // Stopped operations wait for a decision. Store events still refresh the closed panel immediately.
  const idle =
    !operationLimit && !stats.pending && !stats.retrying && stats.readState !== 'unavailable';
  const interval = idle ? Math.max(30_000, pollIntervalMs) : pollIntervalMs;
  useEffect(() => {
    if (!enabled || !visible) return;
    return subscribeQueuePoll(event => {
      if (pendingRefreshIdRef.current === null) void refresh(event);
    }, interval);
  }, [enabled, visible, interval, refresh]);

  return { stats, operations, hasQueueIssues, refresh };
};
