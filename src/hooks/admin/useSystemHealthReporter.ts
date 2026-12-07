import { createCachedRuntimeLoader } from '@/services/runtime/createCachedRuntimeLoader';
import { useEffect, useRef } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useVersion } from '@/context/VersionContext';
import { useIsMutating } from '@tanstack/react-query';
import { getErrorLogs } from '@/services/storage/indexeddb/indexedDbErrorLogService';
import type { UserHealthStatus } from '@/services/admin/healthService';
import { getLocalPersistenceRuntimeSnapshot } from '@/services/storage/indexeddb/indexedDbCore';
import { getSyncQueueTelemetry, listRecentSyncQueueOperations } from '@/services/storage/sync';
import { getRepositoryPerformanceSummary } from '@/services/repositories/repositoryPerformance';
import {
  getOperationalTelemetryEvents,
  getOperationalTelemetrySummary,
} from '@/services/observability/operationalTelemetryRecorder';
import { buildClientOperationalRuntimeSnapshot } from '@/services/observability/clientOperationalRuntimeSnapshot';
import { buildAuthRuntimeSnapshot } from '@/services/auth/authRuntimeSnapshot';
import {
  buildRecentUserHealthEvents,
  buildUserHealthStatus,
  buildSystemHealthSignature,
  canReportSystemHealthForRuntime,
  markSystemHealthReported,
  markSystemHealthSignature,
  readLastSystemHealthReportAt,
  readLastSystemHealthSignature,
  shouldPublishSystemHealth,
  SYSTEM_HEALTH_KEEP_ALIVE_MS,
} from '@/hooks/controllers/systemHealthReporterController';
import { systemHealthReporterLogger } from '@/hooks/hookLoggers';

const REPORT_INTERVAL_MS = 2 * 60 * 1000; // Evaluate the local picture every 2 minutes

const loadHealthService = createCachedRuntimeLoader(() => import('@/services/admin/healthService'));

/**
 * Hook that periodically reports the system health status to Firestore.
 * Runs in the background and only reports if a user is logged in.
 */
export const useSystemHealthReporter = (enabled = true) => {
  const auth = useAuth();
  const { currentUser, role, remoteSyncStatus } = auth;
  const { isOutdated, updateReason } = useVersion();
  const mutatingCount = useIsMutating();
  const lastReportTime = useRef<number>(0);
  const latestSnapshotRef = useRef({
    auth,
    currentUser,
    isOutdated,
    updateReason,
    mutatingCount,
  });

  useEffect(() => {
    latestSnapshotRef.current = {
      auth,
      currentUser,
      isOutdated,
      updateReason,
      mutatingCount,
    };
  });

  const currentUid = currentUser?.uid;

  useEffect(() => {
    if (!enabled || !currentUid || !canReportSystemHealthForRuntime(role, remoteSyncStatus)) {
      return;
    }

    let active = true;
    const reportHealth = async () => {
      try {
        const snapshot = latestSnapshotRef.current;
        const activeUser = snapshot.currentUser;
        if (!activeUser || activeUser.uid !== currentUid) {
          return;
        }
        // The store records its own failed read. The rest of the report remains known.
        const logs = await getErrorLogs(100).catch(() => []);
        const localErrorCount = logs.length;
        const [syncTelemetry, recentSyncOperations] = await Promise.all([
          getSyncQueueTelemetry(),
          // The public reader records this failure. Keep that event and the known counts
          // reportable even when this optional list of recent operations is unavailable.
          listRecentSyncQueueOperations(8).catch(() => []),
        ]);
        if (!active) return;
        const pendingSyncTasks = syncTelemetry.pending;
        const failedSyncTasks = syncTelemetry.failed;
        const conflictSyncTasks = syncTelemetry.conflict;
        const retryingSyncTasks = syncTelemetry.retrying;
        const oldestPendingAgeMs = syncTelemetry.oldestPendingAgeMs;
        const syncBatchSize = syncTelemetry.batchSize;
        const repositoryPerformance = getRepositoryPerformanceSummary();
        const operationalEvents = getOperationalTelemetryEvents();
        const operationalTelemetry = getOperationalTelemetrySummary();
        const localPersistence = getLocalPersistenceRuntimeSnapshot();
        const currentAuth = latestSnapshotRef.current.auth;
        const authRuntime =
          currentAuth.authRuntime ||
          buildAuthRuntimeSnapshot({
            sessionState: currentAuth.sessionState,
            authLoading: currentAuth.isLoading,
            isFirebaseConnected: currentAuth.isFirebaseConnected,
            isOnline: navigator.onLine,
          });
        const runtimeSnapshot = buildClientOperationalRuntimeSnapshot({
          auth: authRuntime,
          localPersistence,
          sync: syncTelemetry,
        });

        const status: UserHealthStatus = buildUserHealthStatus({
          uid: activeUser.uid,
          email: activeUser.email,
          displayName: activeUser.displayName,
          isFirebaseConnected: authRuntime.isFirebaseConnected,
          isOutdated: !!latestSnapshotRef.current.isOutdated,
          remoteSyncReason: currentAuth.remoteSyncState.reason,
          versionUpdateReason: latestSnapshotRef.current.updateReason,
          mutatingCount: latestSnapshotRef.current.mutatingCount,
          localErrorCount,
          degradedLocalPersistence: runtimeSnapshot.degradedLocalPersistence,
          navigatorOnline: navigator.onLine,
          platform: navigator.platform,
          userAgent: navigator.userAgent,
          syncTelemetry: {
            pending: pendingSyncTasks,
            failed: failedSyncTasks,
            conflict: conflictSyncTasks,
            retrying: retryingSyncTasks,
            orphanedTasks: syncTelemetry.orphanedTasks || 0,
            oldestPendingAgeMs,
            batchSize: syncBatchSize,
            oldestPendingBudgetState: syncTelemetry.oldestPendingBudgetState,
            retryingBudgetState: syncTelemetry.retryingBudgetState,
            runtimeState: syncTelemetry.runtimeState,
          },
          repositoryPerformance,
          operationalTelemetry,
          recentEvents: buildRecentUserHealthEvents({
            localErrors: logs,
            operationalEvents,
            recentSyncOperations,
          }),
        });

        const signature = buildSystemHealthSignature(status);
        if (
          !shouldPublishSystemHealth({
            now: Date.now(),
            lastReportedAt: Math.max(
              lastReportTime.current,
              readLastSystemHealthReportAt(activeUser.uid)
            ),
            signature,
            lastSignature: readLastSystemHealthSignature(activeUser.uid),
            keepAliveMs: SYSTEM_HEALTH_KEEP_ALIVE_MS,
          })
        ) {
          return;
        }

        const { reportUserHealth } = await loadHealthService();
        if (!active) return;
        const published = await reportUserHealth(status);
        if (!active || !published) return;
        lastReportTime.current = Date.now();
        markSystemHealthReported(activeUser.uid, lastReportTime.current);
        markSystemHealthSignature(activeUser.uid, signature);
      } catch (error) {
        systemHealthReporterLogger.error('Failed to report status', error);
      }
    };

    // The evaluation below is local and cheap; what used to be expensive was writing
    // to Firestore on every mount, reload and census mutation. Publication is now
    // decided inside reportHealth by comparing the operational picture.
    reportHealth();

    // Setup interval for periodic reporting
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      // Only report if enough time has passed (throttle)
      if (Date.now() - lastReportTime.current >= REPORT_INTERVAL_MS - 5000) {
        reportHealth();
      }
    }, REPORT_INTERVAL_MS);

    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [currentUid, enabled, isOutdated, remoteSyncStatus, role, updateReason]);
};
