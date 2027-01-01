import * as operationalTelemetryRecorderModule from '@/services/observability/operationalTelemetryRecorder';
import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';

const ensureDbReady = vi.fn();
const getStats = vi.fn();
const getTelemetry = vi.fn();
const listRecentOperations = vi.fn();
const getDomainMetrics = vi.fn();
const queueDailyRecordTaskWithLocalRecord = vi.fn();
const processQueue = vi.fn();
const recordOperationalTelemetry = vi.fn();

vi.mock('@/services/storage/indexeddb/indexedDbCore', () => ({
  ensureDbReady,
}));

vi.mock('@/services/storage/sync/browserSyncRuntime', () => ({
  createBrowserSyncRuntime: () => ({ getOwnerKey: () => null }),
}));

vi.mock('@/services/storage/sync/dexieSyncQueueStore', () => ({
  createDexieSyncQueueStore: () => ({}),
}));

vi.mock('@/services/storage/sync/firestoreSyncTransport', () => ({
  createFirestoreSyncTransport: () => ({}),
}));

vi.mock('@/services/storage/sync/syncQueueEngine', () => ({
  createSyncQueueEngine: () => ({
    getStats,
    getTelemetry,
    listRecentOperations,
    getDomainMetrics,
    queueDailyRecordTaskWithLocalRecord,
    processQueue,
    triggerProcessing: vi.fn(),
    ensureOnlineListener: vi.fn(),
  }),
}));
let telemetryRecorderSpy: ReturnType<typeof vi.spyOn> | undefined;
beforeEach(() => {
  telemetryRecorderSpy = vi
    .spyOn(operationalTelemetryRecorderModule, 'recordOperationalTelemetry')
    .mockImplementation(
      recordOperationalTelemetry as typeof operationalTelemetryRecorderModule.recordOperationalTelemetry
    );
});
afterEach(() => {
  telemetryRecorderSpy?.mockRestore();
});

describe('publicSyncQueue operational fallback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns blocked telemetry and records an event when sync telemetry cannot be read', async () => {
    ensureDbReady.mockRejectedValueOnce(new Error('IndexedDB unavailable'));

    const { getSyncQueueTelemetry } = await import('@/services/storage/sync/publicSyncQueue');
    const telemetry = await getSyncQueueTelemetry();

    expect(telemetry.readState).toBe('unavailable');
    expect(telemetry.runtimeState).toBe('blocked');
    expect(telemetry.issues).toEqual(['IndexedDB unavailable']);
    expect(recordOperationalTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'sync',
        operation: 'sync_queue_telemetry_unavailable',
        runtimeState: 'blocked',
      })
    );
  });

  it('records a structured event when enqueueing a daily record sync task fails', async () => {
    ensureDbReady.mockRejectedValueOnce(new Error('queue closed'));

    const { queueDailyRecordSyncTaskWithLocalRecord } =
      await import('@/services/storage/sync/publicSyncQueue');
    await queueDailyRecordSyncTaskWithLocalRecord(
      { date: '2026-03-23' } as never,
      { contexts: ['clinical'] },
      { authoringSession: { ownerKey: null, epoch: 0, generation: 0 } } as never
    );

    expect(recordOperationalTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'sync',
        operation: 'sync_queue_transactional_enqueue_failure',
        runtimeState: 'blocked',
        context: expect.objectContaining({
          type: 'UPDATE_DAILY_RECORD',
          date: '2026-03-23',
          contexts: ['clinical'],
        }),
      })
    );
  });

  it.each(['initialization', 'operations'])(
    'rejects an unavailable %s read and recovers without inventing an empty queue',
    async source => {
      const failure = new Error('Synthetic queue read unavailable');
      if (source === 'initialization') ensureDbReady.mockRejectedValueOnce(failure);
      else listRecentOperations.mockRejectedValueOnce(failure);
      const { listRecentSyncQueueOperations } =
        await import('@/services/storage/sync/publicSyncQueue');

      await expect(listRecentSyncQueueOperations(5)).rejects.toBe(failure);
      expect(recordOperationalTelemetry).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: 'sync_queue_recent_operations_unavailable',
          status: 'failed',
          runtimeState: 'blocked',
        })
      );

      const operation = {
        id: 12,
        type: 'UPDATE_DAILY_RECORD',
        status: 'FAILED',
        timestamp: 1,
        retryCount: 0,
      };
      listRecentOperations.mockResolvedValueOnce([operation]);
      await expect(listRecentSyncQueueOperations(5)).resolves.toEqual([operation]);
      listRecentOperations.mockResolvedValueOnce([]);
      await expect(listRecentSyncQueueOperations(5)).resolves.toEqual([]);
    }
  );

  it('records a structured event when processing the queue fails', async () => {
    ensureDbReady.mockResolvedValueOnce(undefined);
    processQueue.mockRejectedValueOnce(new Error('transport failed'));

    const { processSyncQueue } = await import('@/services/storage/sync/publicSyncQueue');
    await processSyncQueue();

    expect(recordOperationalTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'sync',
        operation: 'sync_queue_process_failure',
        runtimeState: 'blocked',
        context: expect.objectContaining({
          errorName: 'Error',
        }),
      })
    );
  });

  it('self-heals transient DatabaseClosedError in queueDailyRecordSyncTaskWithLocalRecord and processSyncQueue via forceHealthCheck', async () => {
    ensureDbReady.mockResolvedValue(undefined);
    const closedError = Object.assign(new Error('Database has been closed'), {
      name: 'DatabaseClosedError',
    });
    queueDailyRecordTaskWithLocalRecord.mockRejectedValueOnce(closedError).mockResolvedValueOnce({
      accepted: true,
      mode: 'queued',
      pendingTasks: 1,
      maxPendingTasks: 50,
    });
    processQueue.mockRejectedValueOnce(closedError).mockResolvedValueOnce(undefined);

    const { queueDailyRecordSyncTaskWithLocalRecord, processSyncQueue } =
      await import('@/services/storage/sync/publicSyncQueue');
    const enqueued = await queueDailyRecordSyncTaskWithLocalRecord(
      { date: '2026-12-07' } as never,
      { contexts: ['clinical'] },
      { authoringSession: { ownerKey: null, epoch: 0, generation: 0 } } as never
    );
    await processSyncQueue();

    expect(enqueued.accepted).toBe(true);
    expect(ensureDbReady).toHaveBeenCalledWith({
      forceHealthCheck: true,
      allowRecoveryWhenMock: true,
    });
    expect(recordOperationalTelemetry).not.toHaveBeenCalled();
  });
});
