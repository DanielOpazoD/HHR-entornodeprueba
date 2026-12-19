// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import * as indexedDbCore from '@/services/storage/indexeddb/indexedDbCore';
import { admitLocalRecords } from '@/services/storage/indexeddb/indexedDbRecordAdmission';
import {
  deleteRecordStrict,
  saveRecordStrict,
} from '@/services/storage/indexeddb/indexedDbRecordService';
import {
  clearErrorLogs,
  getErrorLogs,
  saveErrorLog,
} from '@/services/storage/indexeddb/indexedDbErrorLogService';
import { startBrowserSyncWakeup } from '@/services/storage/sync/browserSyncRuntime';
import * as telemetryRecorder from '@/services/observability/operationalTelemetryRecorder';
import {
  buildOperationalTelemetryAlert,
  shouldAlertOperationalTelemetry,
} from '@/shared/observability/operationalTelemetryIngestPolicy';
import { sanitizeOperationalTelemetryEvent } from '@/shared/observability/operationalTelemetryPrivacy';
import { clearAllRecordsForTests } from '@/tests/support/indexedDbTestReset';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { ErrorLog } from '@/services/utils/errorService';

const DATE = '2026-12-07';

const createNamedError = (name: string, message: string): Error => {
  const err = new Error(message);
  err.name = name;
  return err;
};

describe('indexedDbAdmissionResilience', () => {
  beforeEach(async () => {
    await clearAllRecordsForTests();
    await indexedDbCore.hospitalDB.syncQueue.clear();
    await clearErrorLogs();
    localStorage.clear();
    localStorage.setItem(SESSION_OWNER_KEY, 'user:clinician-a');
    setSessionGeneration('user:clinician-a', 'user:clinician-a');
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('rejects already-superseded observations without writing or alerting telemetry', async () => {
    const record = DataFactory.createMockDailyRecord(DATE);
    const telemetrySpy = vi.spyOn(telemetryRecorder, 'recordOperationalTelemetry');

    await expect(
      admitLocalRecords([{ record, serverConfirmed: true, isCurrent: () => false }])
    ).rejects.toThrow('La sesión o la observación cambió');

    expect(await indexedDbCore.hospitalDB.dailyRecords.get(DATE)).toBeUndefined();
    expect(telemetrySpy).not.toHaveBeenCalled();
  });

  it('rejects mid-transaction superseded observations and rolls back without alerting telemetry', async () => {
    const record = DataFactory.createMockDailyRecord(DATE);
    const telemetrySpy = vi.spyOn(telemetryRecorder, 'recordOperationalTelemetry');
    let checks = 0;
    const isCurrent = () => {
      checks += 1;
      // Current before entering transaction, superseded once inside transaction loop.
      return checks <= 2;
    };

    await expect(admitLocalRecords([{ record, serverConfirmed: true, isCurrent }])).rejects.toThrow(
      'La sesión o la observación cambió'
    );

    expect(await indexedDbCore.hospitalDB.dailyRecords.get(DATE)).toBeUndefined();
    expect(telemetrySpy).not.toHaveBeenCalled();
  });

  it('rejects session-owner change mid-admission without alerting telemetry', async () => {
    const record = DataFactory.createMockDailyRecord(DATE);
    const telemetrySpy = vi.spyOn(telemetryRecorder, 'recordOperationalTelemetry');
    const realGet = indexedDbCore.hospitalDB.dailyRecords.get.bind(
      indexedDbCore.hospitalDB.dailyRecords
    );
    vi.spyOn(indexedDbCore.hospitalDB.dailyRecords, 'get').mockImplementation(key => {
      localStorage.setItem(SESSION_OWNER_KEY, 'user:clinician-b');
      return realGet(key);
    });

    await expect(admitLocalRecords([{ record, serverConfirmed: true }])).rejects.toThrow(
      'La sesión o la observación cambió'
    );

    expect(await indexedDbCore.hospitalDB.dailyRecords.get(DATE)).toBeUndefined();
    expect(telemetrySpy).not.toHaveBeenCalled();
  });

  it('records degraded recoverable telemetry (never a failed email alert) in fallback mode', async () => {
    const record = DataFactory.createMockDailyRecord(DATE);
    vi.spyOn(indexedDbCore, 'isDatabaseInFallbackMode').mockReturnValue(true);
    const telemetrySpy = vi.spyOn(telemetryRecorder, 'recordOperationalTelemetry');

    await expect(admitLocalRecords([{ record, serverConfirmed: true }])).rejects.toThrow(
      'La admisión remota requiere IndexedDB y evidencia de cola.'
    );

    expect(telemetrySpy).toHaveBeenCalledTimes(1);
    const recordedEvent = telemetrySpy.mock.calls[0][0];
    expect(recordedEvent).toMatchObject({
      category: 'indexeddb',
      operation: 'indexeddb_save_records',
      status: 'degraded',
      runtimeState: 'recoverable',
      date: DATE,
    });
    expect(recordedEvent.context).toMatchObject({
      count: 1,
      fallbackUsed: true,
      errorName: 'InvalidStateError',
    });

    const sanitized = sanitizeOperationalTelemetryEvent({
      ...recordedEvent,
      timestamp: '2026-12-08T01:39:49.653Z',
    });
    expect(shouldAlertOperationalTelemetry(sanitized)).toBe(false);
    expect(sanitized.context).toMatchObject({
      count: 1,
      fallbackUsed: true,
      errorName: 'InvalidStateError',
    });
  });

  it('recovers once via forceHealthCheck on transient DatabaseClosedError during admission', async () => {
    const record = DataFactory.createMockDailyRecord(DATE);
    const ensureSpy = vi.spyOn(indexedDbCore, 'ensureDbReady').mockResolvedValue(undefined);
    const telemetrySpy = vi.spyOn(telemetryRecorder, 'recordOperationalTelemetry');
    const realBulkPut = indexedDbCore.hospitalDB.dailyRecords.bulkPut.bind(
      indexedDbCore.hospitalDB.dailyRecords
    );
    let failedOnce = false;
    vi.spyOn(indexedDbCore.hospitalDB.dailyRecords, 'bulkPut').mockImplementation(
      (...args: Parameters<typeof realBulkPut>) => {
        if (!failedOnce) {
          failedOnce = true;
          return Promise.reject(
            createNamedError('DatabaseClosedError', 'Database has been closed')
          );
        }
        return realBulkPut(...args);
      }
    );

    const results = await admitLocalRecords([{ record, serverConfirmed: true }]);

    expect(results).toEqual([{ date: DATE, status: 'admitted', record }]);
    expect(await indexedDbCore.hospitalDB.dailyRecords.get(DATE)).toEqual(record);
    expect(ensureSpy).toHaveBeenNthCalledWith(1, {});
    expect(ensureSpy).toHaveBeenNthCalledWith(2, {
      forceHealthCheck: true,
      allowRecoveryWhenMock: true,
    });
    expect(telemetrySpy).not.toHaveBeenCalled();
  });

  it('preserves clinical date and errorName in sanitized alerts for persistent admission failures', async () => {
    const record = DataFactory.createMockDailyRecord(DATE);
    const telemetrySpy = vi.spyOn(telemetryRecorder, 'recordOperationalTelemetry');
    vi.spyOn(indexedDbCore.hospitalDB.dailyRecords, 'bulkPut').mockRejectedValue(
      createNamedError('QuotaExceededError', 'Disk quota exceeded for patient Juan Perez')
    );

    await expect(admitLocalRecords([{ record, serverConfirmed: true }])).rejects.toThrow(
      'Disk quota exceeded'
    );

    expect(telemetrySpy).toHaveBeenCalledTimes(1);
    const recordedEvent = telemetrySpy.mock.calls[0][0];
    const sanitized = sanitizeOperationalTelemetryEvent({
      ...recordedEvent,
      timestamp: '2026-12-08T01:39:49.653Z',
    });

    expect(shouldAlertOperationalTelemetry(sanitized)).toBe(true);
    expect(sanitized.date).toBe(DATE);
    expect(sanitized.context).toEqual({
      count: 1,
      errorName: 'QuotaExceededError',
    });

    const alert = buildOperationalTelemetryAlert(sanitized, 'https://hhr-hospitalizados.app');
    expect(alert.subject).toBe(`[HHR] FALLO · indexeddb_save_records · ${DATE}`);
    expect(alert.body).toContain(`Día clínico: ${DATE}`);
    expect(alert.body).toContain('- errorName: QuotaExceededError');
    expect(alert.body).not.toContain('Juan Perez');
  });

  it('recovers once via forceHealthCheck on transient connection closure in saveRecordStrict and deleteRecordStrict', async () => {
    const record = DataFactory.createMockDailyRecord(DATE);
    const ensureSpy = vi.spyOn(indexedDbCore, 'ensureDbReady').mockResolvedValue(undefined);
    const telemetrySpy = vi.spyOn(telemetryRecorder, 'recordOperationalTelemetry');

    const realPut = indexedDbCore.hospitalDB.dailyRecords.put.bind(
      indexedDbCore.hospitalDB.dailyRecords
    );
    let saveFailedOnce = false;
    vi.spyOn(indexedDbCore.hospitalDB.dailyRecords, 'put').mockImplementation(
      (...args: Parameters<typeof realPut>) => {
        if (!saveFailedOnce) {
          saveFailedOnce = true;
          return Promise.reject(
            createNamedError('InvalidStateError', 'The database connection is closing.')
          );
        }
        return realPut(...args);
      }
    );

    const saveResult = await saveRecordStrict(record);
    expect(saveResult.ok).toBe(true);
    expect(await indexedDbCore.hospitalDB.dailyRecords.get(DATE)).toEqual(record);

    const realDelete = indexedDbCore.hospitalDB.dailyRecords.delete.bind(
      indexedDbCore.hospitalDB.dailyRecords
    );
    let deleteFailedOnce = false;
    vi.spyOn(indexedDbCore.hospitalDB.dailyRecords, 'delete').mockImplementation(
      (...args: Parameters<typeof realDelete>) => {
        if (!deleteFailedOnce) {
          deleteFailedOnce = true;
          return Promise.reject(
            createNamedError('TransactionInactiveError', 'Transaction already finished')
          );
        }
        return realDelete(...args);
      }
    );

    const deleteResult = await deleteRecordStrict(DATE);
    expect(deleteResult.ok).toBe(true);
    expect(await indexedDbCore.hospitalDB.dailyRecords.get(DATE)).toBeUndefined();
    expect(ensureSpy).toHaveBeenCalledWith({
      forceHealthCheck: true,
      allowRecoveryWhenMock: true,
    });
    expect(telemetrySpy).not.toHaveBeenCalled();
  });

  it('removes orphaned UPDATE_DAILY_RECORD syncQueue tasks atomically when deleting a day', async () => {
    const record = DataFactory.createMockDailyRecord(DATE, {
      lastUpdated: '2026-03-19T12:00:00.000Z',
    });
    await saveRecordStrict(record);
    await indexedDbCore.hospitalDB.syncQueue.add({
      opId: 'orphan-delete-op-1',
      type: 'UPDATE_DAILY_RECORD',
      status: 'PENDING',
      payload: record,
      timestamp: Date.now(),
      retryCount: 0,
      key: `daily:${DATE}`,
    });

    const deleteResult = await deleteRecordStrict(DATE);
    expect(deleteResult.ok).toBe(true);
    expect(await indexedDbCore.hospitalDB.dailyRecords.get(DATE)).toBeUndefined();
    expect(
      await indexedDbCore.hospitalDB.syncQueue.where('key').equals(`daily:${DATE}`).count()
    ).toBe(0);
  });

  it('does not emit indexeddb_get_error_logs telemetry when session changes mid-read', async () => {
    await saveErrorLog({
      id: 'err-1',
      timestamp: '2026-12-08T01:00:00.000Z',
      message: 'Synthetic local error',
      severity: 'medium',
    } as ErrorLog);

    const telemetrySpy = vi.spyOn(telemetryRecorder, 'recordOperationalTelemetry');
    const realOrderBy = indexedDbCore.hospitalDB.errorLogs.orderBy.bind(
      indexedDbCore.hospitalDB.errorLogs
    );
    vi.spyOn(indexedDbCore.hospitalDB.errorLogs, 'orderBy').mockImplementation(index => {
      localStorage.setItem(SESSION_OWNER_KEY, 'user:clinician-b');
      setSessionGeneration('user:clinician-b', 'user:clinician-b');
      return realOrderBy(index);
    });

    await expect(getErrorLogs(10)).rejects.toThrow(
      'La sesión cambió durante la lectura de errores locales.'
    );
    expect(telemetrySpy).not.toHaveBeenCalled();
  });

  it('does not throw in browserSyncRuntime wakeups if document is torn down', () => {
    vi.useFakeTimers();
    const callback = vi.fn();
    const stop = startBrowserSyncWakeup(callback, () => true);

    const originalDocument = globalThis.document;
    try {
      Object.defineProperty(globalThis, 'document', {
        value: undefined,
        configurable: true,
      });
      expect(() => vi.advanceTimersByTime(60_000)).not.toThrow();
    } finally {
      Object.defineProperty(globalThis, 'document', {
        value: originalDocument,
        configurable: true,
      });
      stop();
    }
  });
});
