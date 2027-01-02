import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ErrorLog } from '@/services/utils/errorLogTypes';
import { restoreConsole, suppressConsole } from '@/tests/utils/consoleTestUtils';
import {
  buildDefaultErrorServiceSinks,
  createSafeErrorServiceSink,
  externalTelemetryErrorSink,
  runErrorServiceSinks,
} from '@/services/utils/errorServiceSinks';
import { logAuditEvent } from '@/services/admin/auditService';
import * as indexedDbErrorLogService from '@/services/storage/indexeddb/indexedDbErrorLogService';
import * as operationalTelemetryExternalAdapter from '@/services/observability/operationalTelemetryExternalAdapter';

const buildErrorLog = (severity: ErrorLog['severity'] = 'high'): ErrorLog => ({
  id: 'err-1',
  timestamp: '2026-03-08T12:00:00.000Z',
  message: 'Fallo de prueba',
  severity,
  context: { module: 'test' },
  url: 'http://localhost:3000',
  userAgent: 'vitest',
});

describe('errorServiceSinks', () => {
  let saveErrorLogSpy: ReturnType<typeof vi.spyOn>;
  let dispatchExternalSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    saveErrorLogSpy = vi
      .spyOn(indexedDbErrorLogService, 'saveErrorLog')
      .mockResolvedValue(undefined);
    dispatchExternalSpy = vi
      .spyOn(operationalTelemetryExternalAdapter, 'dispatchOperationalTelemetryExternally')
      .mockResolvedValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sends high severity errors to external telemetry, never to the clinical audit', async () => {
    const errorLog = buildErrorLog('high');

    await runErrorServiceSinks(errorLog, buildDefaultErrorServiceSinks({ allowDevConsole: false }));
    await externalTelemetryErrorSink(errorLog);

    expect(saveErrorLogSpy).toHaveBeenCalledTimes(1);
    expect(logAuditEvent).not.toHaveBeenCalled();
    expect(dispatchExternalSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'sync',
        status: 'failed',
        operation: 'error_service_log',
      })
    );
  });

  it('fans out through default sinks without duplicating IndexedDB persistence', async () => {
    const sinks = buildDefaultErrorServiceSinks({ allowDevConsole: false });
    const errorLog = buildErrorLog('medium');

    await runErrorServiceSinks(errorLog, sinks);

    expect(saveErrorLogSpy).toHaveBeenCalledTimes(1);
    expect(logAuditEvent).not.toHaveBeenCalled();
    expect(dispatchExternalSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'degraded',
      })
    );
  });

  it('wraps sink errors without aborting the pipeline', async () => {
    const consoleSpies = suppressConsole(['error']);
    const sink = createSafeErrorServiceSink(
      'broken-sink',
      vi.fn().mockRejectedValue(new Error('broken'))
    );

    try {
      await expect(sink(buildErrorLog('low'))).resolves.toBeUndefined();
    } finally {
      restoreConsole(consoleSpies);
    }
  });
});
