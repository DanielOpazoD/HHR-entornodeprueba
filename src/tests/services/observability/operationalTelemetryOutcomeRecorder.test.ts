import { describe, expect, it } from 'vitest';
import { __testing } from '@/services/observability/operationalTelemetryOutcomeRecorder';
import { sanitizeOperationalTelemetryEvent } from '@/shared/observability/operationalTelemetryPrivacy';

describe('operationalTelemetryOutcomeRecorder', () => {
  it('builds outcome telemetry with deterministic fallback issue messages', () => {
    expect(
      __testing.buildOperationalOutcomeTelemetryEvent(
        'backup',
        'backup_census_excel',
        { status: 'partial', issues: [{ message: 'Primero' }, { message: '' }, {}] },
        { date: '2026-04-27', context: { file: 'census.xlsx' } }
      )
    ).toEqual({
      category: 'backup',
      operation: 'backup_census_excel',
      status: 'partial',
      date: '2026-04-27',
      context: { file: 'census.xlsx' },
      issues: ['Primero', '', 'Sin detalle'],
    });
  });

  it('builds error telemetry preserving runtime state and caller context precedence', () => {
    const result = __testing.buildOperationalErrorTelemetryEvent(
      'backup',
      'backup_census_excel',
      new Error('socket down'),
      {
        code: 'backup_failed',
        message: 'Upload failed',
        severity: 'error',
        runtimeState: 'retryable',
        userSafeMessage: 'No se pudo respaldar.',
        context: { errorCode: 'inner', attempt: 1 },
      },
      { date: '2026-04-27', context: { errorCode: 'caller', file: 'census.xlsx' } }
    );

    expect(result.operationalError).toMatchObject({
      code: 'backup_failed',
      message: 'socket down',
      runtimeState: 'retryable',
      userSafeMessage: 'No se pudo respaldar.',
    });
    expect(result.telemetryEvent).toEqual({
      category: 'backup',
      operation: 'backup_census_excel',
      status: 'degraded',
      runtimeState: 'retryable',
      date: '2026-04-27',
      context: {
        errorCode: 'caller',
        attempt: 1,
        errorName: 'Error',
        originalName: 'Error',
        file: 'census.xlsx',
      },
      issues: ['No se pudo respaldar.'],
    });
  });

  it('derives blocked telemetry for critical errors without runtime state', () => {
    const result = __testing.buildOperationalErrorTelemetryEvent(
      'sync',
      'firestore_write',
      'permission denied',
      {
        code: 'sync_blocked',
        message: 'Sync blocked',
        severity: 'critical',
      }
    );

    expect(result.telemetryEvent.status).toBe('failed');
    expect(result.telemetryEvent.runtimeState).toBe('blocked');
    expect(result.telemetryEvent.context).toEqual({
      errorCode: 'sync_blocked',
      originalValue: 'permission denied',
    });
  });

  it('preserves allowlisted errorName through the privacy gate without leaking raw messages', () => {
    const quotaError = new Error('Storage full for patient Juan Perez');
    quotaError.name = 'QuotaExceededError';
    const { telemetryEvent } = __testing.buildOperationalErrorTelemetryEvent(
      'indexeddb',
      'indexeddb_save_records',
      quotaError,
      {
        code: 'indexeddb_save_records_failed',
        message: 'No fue posible guardar registros locales en bloque.',
        severity: 'error',
        userSafeMessage: 'No fue posible guardar registros locales.',
        context: { count: 1 },
      },
      { date: '2026-12-07' }
    );

    const sanitized = sanitizeOperationalTelemetryEvent({
      ...telemetryEvent,
      timestamp: '2026-12-08T01:39:49.653Z',
    });

    expect(sanitized.context).toEqual({
      count: 1,
      errorName: 'QuotaExceededError',
    });
    expect(JSON.stringify(sanitized)).not.toContain('Juan Perez');
  });

  it('handles malformed issue payloads without throwing', () => {
    expect(
      __testing.buildOperationalOutcomeTelemetryEvent('sync', 'firestore_write', {
        status: 'failed',
        issues: [
          null as unknown as { message?: string },
          0 as unknown as { message?: string },
          { message: '' } as unknown as { message?: string },
          {},
        ],
      })
    ).toEqual({
      category: 'sync',
      operation: 'firestore_write',
      status: 'failed',
      issues: ['Sin detalle', 'Sin detalle', '', 'Sin detalle'],
      date: undefined,
      context: undefined,
    });
  });
});
