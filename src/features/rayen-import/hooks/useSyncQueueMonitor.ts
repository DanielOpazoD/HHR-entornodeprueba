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
} from '@/features/rayen-import/hooks/syncQueueMonitorController';

export const SYNC_QUEUE_POLL_INTERVAL_MS = 4000;

const isDocumentVisible = () =>
  typeof document === 'undefined' || document.visibilityState !== 'hidden';

const areSyncQueueStatsEqual = (a: SyncQueueStats, b: SyncQueueStats): boolean =>
  a.pending === b.pending &&
  a.failed === b.failed &&
  a.retrying === b.retrying &&
  a.acked === b.acked &&
  a.conflict === b.conflict &&
  a.oldestPendingAgeMs === b.oldestPendingAgeMs &&
  a.batchSize === b.batchSize &&
  a.runtimeState === b.runtimeState &&
  a.readState === b.readState &&
  a.recentOperationsReadState === b.recentOperationsReadState;

const areSyncQueueOperationsEqual = (
  a: readonly SyncQueueOperation[],
  b: readonly SyncQueueOperation[]
): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (!left || !right) return false;
    if (
      left.id !== right.id ||
      left.status !== right.status ||
      left.retryCount !== right.retryCount ||
      left.timestamp !== right.timestamp ||
      left.nextAttemptAt !== right.nextAttemptAt ||
      left.error !== right.error ||
      left.lastErrorCode !== right.lastErrorCode ||
      left.lastErrorAt !== right.lastErrorAt
    ) {
      return false;
    }
  }
  return true;
};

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
        setSnapshot(prev => {
          if (
            prev.epoch === epoch &&
            areSyncQueueStatsEqual(prev.stats, nextStats) &&
            areSyncQueueOperationsEqual(prev.operations, nextOperations)
          )
            return prev;
          return { epoch, stats: nextStats, operations: nextOperations };
        });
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
  const interval =
    operationLimit === 0 && !hasQueueIssues ? Math.max(30_000, pollIntervalMs) : pollIntervalMs;
  useEffect(() => {
    if (!enabled || !visible) return;
    return subscribeQueuePoll(event => {
      if (pendingRefreshIdRef.current === null) void refresh(event);
    }, interval);
  }, [enabled, visible, interval, refresh]);

  return { stats, operations, hasQueueIssues, refresh };
};
