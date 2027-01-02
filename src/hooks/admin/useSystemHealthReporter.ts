import { createCachedRuntimeLoader } from '@/services/runtime/createCachedRuntimeLoader';
import { useEffect, useRef } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useVersion } from '@/context/VersionContext';
import { useQueryClient } from '@tanstack/react-query';
import { getErrorLogs } from '@/services/storage/indexeddb/indexedDbErrorLogService';
import type { UserHealthStatus } from '@/services/admin/healthService';
import { getLocalPersistenceRuntimeSnapshot } from '@/services/storage/indexeddb/indexedDbCore';
import { countPendingCudyrArchiveTasks } from '@/services/storage/sync/cudyrArchiveOutbox';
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
  const queryClient = useQueryClient();
  const lastReportTime = useRef<number>(0);
  const latestSnapshotRef = useRef({
    auth,
    currentUser,
    isOutdated,
    updateReason,
  });

  useEffect(() => {
    latestSnapshotRef.current = {
      auth,
      currentUser,
      isOutdated,
      updateReason,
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
        const cudyrOutbox = await countPendingCudyrArchiveTasks().catch(() => null);
        if (!active) return;
        const syncTelemetry = {
          pending: cudyrOutbox?.pending ?? 0,
          failed: cudyrOutbox?.failed ?? 0,
          conflict: 0,
          retrying: 0,
          orphanedTasks: 0,
          oldestPendingAgeMs: 0,
          batchSize: 1,
          runtimeState: (cudyrOutbox === null
            ? 'blocked'
            : cudyrOutbox.failed > 0
              ? 'degraded'
              : 'ok') as 'ok' | 'degraded' | 'blocked',
          readState: (cudyrOutbox === null ? 'unavailable' : 'ok') as 'ok' | 'unavailable',
        };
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
          mutatingCount: queryClient.isMutating(),
          localErrorCount,
          degradedLocalPersistence: runtimeSnapshot.degradedLocalPersistence,
          navigatorOnline: navigator.onLine,
          platform: navigator.platform,
          userAgent: navigator.userAgent,
          syncTelemetry,
          repositoryPerformance,
          operationalTelemetry,
          recentEvents: buildRecentUserHealthEvents({
            localErrors: logs,
            operationalEvents,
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
  }, [currentUid, enabled, isOutdated, queryClient, remoteSyncStatus, role, updateReason]);
};
