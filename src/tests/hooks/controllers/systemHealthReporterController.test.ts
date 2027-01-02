import { describe, expect, it } from 'vitest';
import {
  buildRecentUserHealthEvents,
  buildUserHealthStatus,
  canReportSystemHealthForRole,
  canReportSystemHealthForRuntime,
} from '@/hooks/controllers/systemHealthReporterController';

describe('systemHealthReporterController', () => {
  it('allows health reporting only for admin and nursing roles', () => {
    expect(canReportSystemHealthForRole('admin')).toBe(true);
    expect(canReportSystemHealthForRole('nurse_hospital')).toBe(true);
    expect(canReportSystemHealthForRole('doctor_urgency')).toBe(false);
    expect(canReportSystemHealthForRole('viewer')).toBe(false);
    expect(canReportSystemHealthForRole(undefined)).toBe(false);
  });

  it('allows runtime health reporting only when the remote sync runtime is ready', () => {
    expect(canReportSystemHealthForRuntime('admin', 'ready')).toBe(true);
    expect(canReportSystemHealthForRuntime('nurse_hospital', 'ready')).toBe(true);
    expect(canReportSystemHealthForRuntime('admin', 'local_only')).toBe(false);
    expect(canReportSystemHealthForRuntime('admin', 'bootstrapping')).toBe(false);
    expect(canReportSystemHealthForRuntime('viewer', 'ready')).toBe(false);
  });

  it('builds a normalized health payload with sync and repository metrics', () => {
    const status = buildUserHealthStatus({
      uid: 'u1',
      email: 'user@example.com',
      displayName: 'User',
      isFirebaseConnected: true,
      isOutdated: false,
      remoteSyncReason: 'ready',
      versionUpdateReason: 'current',
      mutatingCount: 2,
      localErrorCount: 3,
      degradedLocalPersistence: true,
      navigatorOnline: true,
      platform: 'MacIntel',
      userAgent: 'Vitest',
      syncTelemetry: {
        pending: 4,
        failed: 1,
        conflict: 2,
        retrying: 1,
        orphanedTasks: 2,
        oldestPendingAgeMs: 9000,
        batchSize: 25,
        oldestPendingBudgetState: 'ok',
        retryingBudgetState: 'warning',
        runtimeState: 'degraded',
      },
      repositoryPerformance: {
        totalRecorded: 12,
        warningCount: 3,
        slowestOperationMs: 480,
        slowestOperation: 'getForDate',
        latestWarningAt: '2026-03-01T00:00:00.000Z',
        recentWarningOperations: [],
      },
      operationalTelemetry: {
        recentEventCount: 5,
        recentFailedCount: 2,
        recentObservedCount: 3,
        recentRetryableCount: 1,
        recentRecoverableCount: 1,
        recentDegradedCount: 0,
        recentBlockedCount: 1,
        recentUnauthorizedCount: 0,
        lastHourObservedCount: 2,
        syncFailureCount: 1,
        syncObservedCount: 2,
        degradedLocalCount: 1,
        indexedDbObservedCount: 1,
        clinicalDocumentObservedCount: 1,
        createDayObservedCount: 1,
        handoffObservedCount: 1,
        exportObservedCount: 1,
        backupObservedCount: 1,
        exportOrBackupObservedCount: 2,
        dailyRecordRecoveredRealtimeNullCount: 1,
        dailyRecordConfirmedRealtimeNullCount: 0,
        syncReadUnavailableCount: 1,
        indexedDbFallbackModeCount: 1,
        authBootstrapTimeoutCount: 1,
        topObservedCategory: 'backup',
        topObservedOperation: 'backup_handoff_pdf',
        latestObservedOperation: 'backup_handoff_pdf',
        latestRuntimeState: 'recoverable',
        latestIssueAt: '2026-03-02T00:00:00.000Z',
      },
    });

    expect(status.pendingMutations).toBe(6);
    expect(status.pendingSyncTasks).toBe(4);
    expect(status.syncOrphanedTasks).toBe(2);
    expect(status.remoteSyncReason).toBe('ready');
    expect(status.versionUpdateReason).toBe('current');
    expect(status.failedSyncTasks).toBe(1);
    expect(status.degradedLocalPersistence).toBe(true);
    expect(status.repositoryWarningCount).toBe(3);
    expect(status.slowestRepositoryOperationMs).toBe(480);
    expect(status.operationalObservedCount).toBe(3);
    expect(status.operationalFailureCount).toBe(2);
    expect(status.operationalRetryableCount).toBe(1);
    expect(status.operationalRecoverableCount).toBe(1);
    expect(status.operationalBlockedCount).toBe(1);
    expect(status.operationalLastHourObservedCount).toBe(2);
    expect(status.operationalSyncObservedCount).toBe(2);
    expect(status.operationalIndexedDbObservedCount).toBe(1);
    expect(status.operationalClinicalDocumentObservedCount).toBe(1);
    expect(status.operationalCreateDayObservedCount).toBe(1);
    expect(status.operationalHandoffObservedCount).toBe(1);
    expect(status.operationalExportBackupObservedCount).toBe(2);
    expect(status.operationalDailyRecordRecoveredRealtimeNullCount).toBe(1);
    expect(status.operationalSyncReadUnavailableCount).toBe(1);
    expect(status.operationalIndexedDbFallbackModeCount).toBe(1);
    expect(status.operationalAuthBootstrapTimeoutCount).toBe(1);
    expect(status.operationalTopObservedCategory).toBe('backup');
    expect(status.operationalTopObservedOperation).toBe('backup_handoff_pdf');
    expect(status.latestOperationalOperation).toBe('backup_handoff_pdf');
    expect(status.latestOperationalRuntimeState).toBe('recoverable');
    expect(status.appVersion).toContain('sync-batch:25');
    // The route is the server fence's; the build no longer claims a mode it does not decide.
    expect(status.appVersion).not.toContain('authority:');
  });

  it('builds recent user health events from non-success operational telemetry', () => {
    const events = buildRecentUserHealthEvents({
      operationalEvents: [
        {
          category: 'sync',
          status: 'success',
          operation: 'firestore_write',
          timestamp: '2026-05-21T14:04:00.000Z',
          issues: [],
        },
        {
          category: 'sync',
          status: 'failed',
          runtimeState: 'blocked',
          operation: 'firestore_write',
          timestamp: '2026-05-21T14:03:00.000Z',
          issues: ['permission-denied'],
          context: {
            route: '/censo',
            button: 'Reintentar sincronizacion',
            patientName: 'Paciente Sintético',
            rut: '11111111-1',
          },
        },
      ],
    });

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      id: 'operational:sync:firestore_write:2026-05-21T14:03:00.000Z',
      source: 'operational',
      category: 'sync',
      severity: 'critical',
      status: 'open',
      operation: 'firestore_write',
      action: 'Reintentar sincronizacion',
      route: '/censo',
    });
    expect(JSON.stringify(events)).not.toContain('Paciente Sintético');
    expect(JSON.stringify(events)).not.toContain('11111111-1');
  });

  it('keeps a broader default operational window for actionable health triage', () => {
    const events = buildRecentUserHealthEvents({
      operationalEvents: Array.from({ length: 12 }, (_, index) => ({
        category: 'sync' as const,
        status: 'failed' as const,
        runtimeState: 'blocked' as const,
        operation: 'firestore_write' as const,
        timestamp: new Date(Date.parse('2026-05-21T14:00:00.000Z') + index * 1000).toISOString(),
        issues: [`permission-denied-${index}`],
        context: {
          module: 'Censo diario',
          action: 'Guardar dato',
          route: '/censo',
        },
      })),
    });

    expect(events).toHaveLength(12);
    expect(events[0]).toMatchObject({
      operation: 'firestore_write',
      timestamp: '2026-05-21T14:00:11.000Z',
      module: 'Censo diario',
      action: 'Guardar dato',
      route: '/censo',
    });
  });

  it('strips patient PHI while keeping non-PHI triage context for admin health triage', () => {
    const events = buildRecentUserHealthEvents({
      operationalEvents: [
        {
          category: 'daily_record',
          status: 'failed',
          runtimeState: 'blocked',
          operation: 'daily_record_bed_patch_failed',
          timestamp: '2026-05-21T14:03:00.000Z',
          issues: ['Missing or insufficient permissions'],
          context: {
            module: 'Censo diario',
            action: 'Guardar diagnostico',
            route: '/censo',
            clinicalDate: '2026-05-21',
            bedId: 'R1',
            bedLabel: 'Cama R1',
            fieldKey: 'pathology',
            fieldLabel: 'Diagnostico',
            patchType: 'UPDATE_PATIENT',
            diagnosis: 'Neumonia sintética',
            patientName: 'Paciente Sintético',
            rut: '11111111-1',
          },
        },
      ],
    });

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      source: 'operational',
      category: 'daily_record',
      severity: 'critical',
      status: 'open',
      operation: 'daily_record_bed_patch_failed',
      module: 'Censo diario',
      action: 'Guardar diagnostico',
      route: '/censo',
      contextSummary: [
        'fecha clinica: 2026-05-21',
        'cama: Cama R1',
        'campo: Diagnostico',
        'tipo: UPDATE_PATIENT',
        'cama: R1',
        'campo: pathology',
        'module: Censo diario',
        'action: Guardar diagnostico',
      ],
    });
    expect(JSON.stringify(events)).not.toContain('Paciente Sintético');
    expect(JSON.stringify(events)).not.toContain('11111111-1');
    expect(JSON.stringify(events)).not.toContain('Neumonia sintética');
  });
});
