import 'fake-indexeddb/auto';
import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import * as authorityClient from '@/services/storage/firestore/dailyRecordAuthorityCallableClient';
import * as errorServiceModule from '@/services/utils/errorService';
import { spyAuthorityCallableWithSetDoc } from './singleAttemptFirestoreTransactionMock';

vi.mock('firebase/firestore', async importOriginal => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  const { createSingleAttemptFirestoreMock } =
    await import('./singleAttemptFirestoreTransactionMock');
  return { ...actual, ...createSingleAttemptFirestoreMock() };
});

vi.mock('@/services/storage/firestore/firestoreShared', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@/services/storage/firestore/firestoreShared')>();
  return {
    ...actual,
    getRecordDocRef: vi.fn(() => ({ id: 'sync-test-doc-ref' })),
    sanitizeForFirestore: vi.fn(value => value),
  };
});

import { getDoc, setDoc } from 'firebase/firestore';
import {
  processSyncQueue,
  getSyncQueueTelemetry,
  listRecentSyncQueueOperations,
} from '@/services/storage/sync';
import { queueSyncTask } from '@/tests/support/syncQueueTestSupport';
import { resetSyncMutationIdentityForTests } from '@/services/storage/sync/syncMutationIdentity';
import type { DailyRecord } from '@/types/domain/dailyRecord';

describe('storage/sync public entrypoint', () => {
  const FIXED_NOW = 1760000000000;

  const makeRecord = (date: string, marker: string): DailyRecord => ({
    date,
    beds: {},
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: marker,
    nurses: [],
    activeExtraBeds: [],
  });

  let logErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    // These setDoc fixtures intentionally exercise the legacy transport lane.
    await hospitalDB.syncQueue.clear();
    resetSyncMutationIdentityForTests();
    vi.clearAllMocks();
    spyAuthorityCallableWithSetDoc(authorityClient);
    logErrorSpy = vi.spyOn(errorServiceModule, 'logError').mockImplementation(() => {});
    vi.mocked(getDoc).mockResolvedValue({
      exists: () => false,
      data: () => undefined,
    } as Awaited<ReturnType<typeof getDoc>>);
    vi.mocked(setDoc).mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
  });

  it('deduplicates tasks by record date', async () => {
    await queueSyncTask('UPDATE_DAILY_RECORD', makeRecord('2025-01-01', 'v1'));
    await queueSyncTask('UPDATE_DAILY_RECORD', makeRecord('2025-01-01', 'v2'));

    const tasks = await hospitalDB.syncQueue.toArray();
    expect(tasks).toHaveLength(1);
    const payload = tasks[0].payload as DailyRecord;
    expect(payload.lastUpdated).toBe('v2');
  });

  it('stores an extensible sync contract for daily record tasks', async () => {
    const record = makeRecord('2025-01-12', '2025-01-12T10:00:00.000Z');
    record.beds.R1 = {
      bedId: 'R1',
      patientName: 'Paciente Sync',
      rut: '11.111.111-1',
      admissionDate: '2025-01-10',
      admissionTime: '14:30',
      isBlocked: false,
    } as DailyRecord['beds'][string];

    await queueSyncTask('UPDATE_DAILY_RECORD', record, {
      contexts: ['clinical'],
      origin: 'partial_update_retry',
      syncContract: {
        expectedVersion: '2025-01-12T09:00:00.000Z',
        changedPaths: ['beds.R1.pathology'],
      },
    });

    const [task] = await hospitalDB.syncQueue.toArray();

    expect(task.syncContract).toEqual(
      expect.objectContaining({
        expectedVersion: '2025-01-12T09:00:00.000Z',
        recordRevision: '2025-01-12T10:00:00.000Z',
        changedPaths: ['beds.R1.pathology'],
        clinicalEpisodeKeys: ['11.111.111-1__2025-01-10__14:30'],
        mutationId: expect.stringMatching(/^mutation_/),
        clientId: expect.stringMatching(/^client_/),
        tabId: expect.stringMatching(/^tab_/),
      })
    );
  });

  it('prefers persisted clinicalEpisodeId in sync contract episode keys', async () => {
    const record = makeRecord('2025-01-12', '2025-01-12T10:00:00.000Z');
    record.beds.R1 = {
      bedId: 'R1',
      clinicalEpisodeId: 'episode-r1-canonical',
      patientName: 'Paciente Sync',
      rut: '11.111.111-1',
      admissionDate: '2025-01-10',
      admissionTime: '14:30',
      isBlocked: false,
    } as DailyRecord['beds'][string];

    await queueSyncTask('UPDATE_DAILY_RECORD', record);

    const [task] = await hospitalDB.syncQueue.toArray();

    expect(task.syncContract?.clinicalEpisodeKeys).toEqual(['episode-r1-canonical']);
  });

  it('backs off and retries when sync fails', async () => {
    vi.mocked(setDoc).mockRejectedValueOnce(new Error('Network down'));

    await queueSyncTask('UPDATE_DAILY_RECORD', makeRecord('2025-01-02', 'v1'), {
      contexts: ['clinical'],
      origin: 'full_save_retry',
    });
    await processSyncQueue();

    const tasks = await hospitalDB.syncQueue.toArray();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].status).toBe('PENDING');
    expect(tasks[0].retryCount).toBe(1);
    expect(tasks[0].nextAttemptAt || 0).toBeGreaterThan(FIXED_NOW - 1000);
  });

  it('reports queue stats', async () => {
    await queueSyncTask('UPDATE_DAILY_RECORD', makeRecord('2025-01-03', 'v1'));
    const stats = await getSyncQueueTelemetry();
    expect(stats.pending).toBe(1);
    expect(stats.failed).toBe(0);
    expect(stats.conflict).toBe(0);
  });

  it('reports telemetry including retrying and oldest pending age', async () => {
    vi.mocked(setDoc).mockRejectedValueOnce(new Error('Network down'));
    await queueSyncTask('UPDATE_DAILY_RECORD', makeRecord('2025-01-06', 'v1'));
    await processSyncQueue();

    const telemetry = await getSyncQueueTelemetry();
    expect(telemetry.pending).toBe(1);
    expect(telemetry.retrying).toBe(1);
    expect(telemetry.oldestPendingAgeMs).toBeGreaterThanOrEqual(0);
    expect(telemetry.batchSize).toBeGreaterThan(0);
    expect(telemetry.retryingBudgetState).toBe('warning');
    expect(telemetry.runtimeState).toBe('degraded');
  });

  it('rejects new unique tasks when the queue reaches the hard pending cap but still reuses existing keys', async () => {
    for (let i = 0; i < 192; i++) {
      await queueSyncTask(
        'UPDATE_DAILY_RECORD',
        makeRecord(`2025-02-${String(i).padStart(2, '0')}`, `v${i}`)
      );
    }

    const rejected = await queueSyncTask(
      'UPDATE_DAILY_RECORD',
      makeRecord('2025-09-01', 'overflow')
    );
    expect(rejected).toMatchObject({
      accepted: false,
      mode: 'rejected_backpressure',
      pendingTasks: 192,
      maxPendingTasks: 192,
    });

    const reused = await queueSyncTask('UPDATE_DAILY_RECORD', makeRecord('2025-02-00', 'v-reused'));
    expect(reused.accepted).toBe(true);
    expect(reused.mode).toBe('reused');
  });

  it('marks telemetry as blocked when a pending task exceeds the critical queue age budget', async () => {
    await queueSyncTask('UPDATE_DAILY_RECORD', makeRecord('2025-01-11', 'v1'));
    await hospitalDB.syncQueue
      .where('status')
      .equals('PENDING')
      .modify(task => {
        task.timestamp = FIXED_NOW - 901_000;
      });

    const telemetry = await getSyncQueueTelemetry();
    expect(telemetry.oldestPendingBudgetState).toBe('critical');
    expect(telemetry.runtimeState).toBe('blocked');
  });

  it('marks task as failed without retry for non-retryable errors', async () => {
    vi.mocked(setDoc).mockRejectedValueOnce({
      code: 'permission-denied',
      message: 'Missing or insufficient permissions',
    });

    await queueSyncTask('UPDATE_DAILY_RECORD', makeRecord('2025-01-04', 'v1'));
    await processSyncQueue();

    const tasks = await hospitalDB.syncQueue.toArray();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].status).toBe('FAILED');
    expect(tasks[0].retryCount).toBe(0);
    expect(tasks[0].lastErrorCode).toBe('permission-denied');
    expect(tasks[0].lastErrorCategory).toBe('authorization');

    const [operation] = await listRecentSyncQueueOperations(1);
    expect(operation).toMatchObject({
      status: 'FAILED',
      lastErrorCode: 'permission-denied',
      lastErrorCategory: 'authorization',
      lastErrorAction: 'Revisar permisos/reglas y sesión del usuario.',
    });
    expect(operation.lastErrorAt).toEqual(expect.any(Number));
  });

  it('marks task as conflict when remote concurrency conflict occurs', async () => {
    const conflictError = new Error('Concurrency conflict');
    conflictError.name = 'ConcurrencyError';
    vi.mocked(setDoc).mockRejectedValueOnce(conflictError);

    await queueSyncTask('UPDATE_DAILY_RECORD', makeRecord('2025-01-05', 'v1'), {
      contexts: ['handoff'],
      origin: 'partial_update_retry',
    });
    await processSyncQueue();

    const tasks = await hospitalDB.syncQueue.toArray();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].status).toBe('CONFLICT');
    expect(tasks[0].lastErrorCategory).toBe('conflict');
    expect(tasks[0].lastErrorAction).toContain('handoff');
  });

  it('revalidates stale daily record tasks against Firebase before writing', async () => {
    const local = makeRecord('2025-01-13', '2025-01-13T10:10:00.000Z');
    local.beds.R1 = {
      bedId: 'R1',
      patientName: 'Paciente Sync',
      rut: '11.111.111-1',
      age: '40a',
      pathology: 'Diagnostico local stale',
      specialty: 'Medicina',
      status: 'Estable',
      admissionDate: '2025-01-13',
      isBlocked: false,
      bedMode: 'Cuna',
      hasCompanionCrib: false,
      hasWristband: true,
      devices: [],
      surgicalComplication: false,
      isUPC: false,
    } as DailyRecord['beds'][string];

    const remote = makeRecord('2025-01-13', '2025-01-13T10:20:00.000Z');
    remote.beds.R1 = {
      ...local.beds.R1,
      pathology: 'Diagnostico Firebase vigente',
      bedMode: 'Cama',
    };

    vi.mocked(getDoc).mockResolvedValue({
      exists: () => true,
      data: () => remote as unknown as Record<string, unknown>,
    } as Awaited<ReturnType<typeof getDoc>>);

    await queueSyncTask('UPDATE_DAILY_RECORD', local, {
      contexts: ['clinical'],
      origin: 'partial_update_retry',
      syncContract: {
        expectedVersion: '2025-01-13T10:00:00.000Z',
        changedPaths: ['beds.R1.pathology'],
      },
    });

    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    await processSyncQueue();

    expect(setDoc).toHaveBeenCalledTimes(1);
    const writtenRecord = vi.mocked(setDoc).mock.calls[0][1] as DailyRecord;
    expect(writtenRecord.beds.R1.pathology).toBe('Diagnostico local stale');
    expect(writtenRecord.beds.R1.bedMode).toBe('Cama');
    expect(writtenRecord.lastUpdated).toBe('2025-01-13T10:20:00.000Z');
    await expect(hospitalDB.syncQueue.toArray()).resolves.toHaveLength(0);
  });

  it('writes non-stale daily record tasks without remote remerge', async () => {
    const local = makeRecord('2025-01-14', '2025-01-14T10:10:00.000Z');
    local.beds.R1 = {
      bedId: 'R1',
      patientName: 'Paciente Local Vigente',
      rut: '22.222.222-2',
      age: '50a',
      pathology: 'Diagnostico local vigente',
      specialty: 'Medicina',
      status: 'Estable',
      admissionDate: '2025-01-14',
      isBlocked: false,
      bedMode: 'Cuna',
      hasCompanionCrib: false,
      hasWristband: true,
      devices: [],
      surgicalComplication: false,
      isUPC: false,
    } as DailyRecord['beds'][string];

    const remote = makeRecord('2025-01-14', '2025-01-14T10:00:00.000Z');
    remote.beds.R1 = {
      ...local.beds.R1,
      pathology: 'Diagnostico remoto anterior',
      bedMode: 'Cama',
    };

    vi.mocked(getDoc).mockResolvedValue({
      exists: () => true,
      data: () => remote as unknown as Record<string, unknown>,
    } as Awaited<ReturnType<typeof getDoc>>);

    await queueSyncTask('UPDATE_DAILY_RECORD', local, {
      contexts: ['clinical'],
      origin: 'partial_update_retry',
      syncContract: {
        expectedVersion: remote.lastUpdated,
        changedPaths: ['beds.R1.pathology'],
      },
    });

    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    await processSyncQueue();

    expect(setDoc).toHaveBeenCalledTimes(1);
    const writtenRecord = vi.mocked(setDoc).mock.calls[0][1] as DailyRecord;
    expect(writtenRecord.beds.R1.pathology).toBe('Diagnostico local vigente');
    expect(writtenRecord.beds.R1.bedMode).toBe('Cuna');
    expect(writtenRecord.lastUpdated).toBe(local.lastUpdated);
    await expect(hospitalDB.syncQueue.toArray()).resolves.toHaveLength(0);
  });

  it('keeps stale revalidated tasks in conflict when clinical consistency is blocked', async () => {
    const local = makeRecord('2025-01-15', '2025-01-15T10:10:00.000Z');
    const duplicatedPatient = {
      bedId: 'R1',
      patientName: 'Paciente Duplicado',
      rut: '33.333.333-3',
      age: '60a',
      pathology: 'Diagnostico local',
      specialty: 'Medicina',
      status: 'Estable',
      admissionDate: '2025-01-15',
      isBlocked: false,
      bedMode: 'Cama',
      hasCompanionCrib: false,
      hasWristband: true,
      devices: [],
      surgicalComplication: false,
      isUPC: false,
    } as DailyRecord['beds'][string];
    local.beds.R1 = duplicatedPatient;
    local.beds.R2 = { ...duplicatedPatient, bedId: 'R2' };

    const remote = makeRecord('2025-01-15', '2025-01-15T10:20:00.000Z');
    remote.beds.R1 = { ...duplicatedPatient, patientName: '' };
    remote.beds.R2 = { ...duplicatedPatient, patientName: '' };

    vi.mocked(getDoc).mockResolvedValue({
      exists: () => true,
      data: () => remote as unknown as Record<string, unknown>,
    } as Awaited<ReturnType<typeof getDoc>>);

    await queueSyncTask('UPDATE_DAILY_RECORD', local, {
      contexts: ['clinical'],
      origin: 'partial_update_retry',
      syncContract: {
        expectedVersion: '2025-01-15T10:00:00.000Z',
        changedPaths: ['beds.R1', 'beds.R2'],
      },
    });

    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    await processSyncQueue();

    expect(setDoc).not.toHaveBeenCalled();
    const [task] = await hospitalDB.syncQueue.toArray();
    expect(task.status).toBe('CONFLICT');
    expect(task.lastErrorCategory).toBe('conflict');
    expect(task.syncContract?.changedPaths).toEqual(['beds.R1', 'beds.R2']);
  });

  it('does not process tasks scheduled for a future retry window', async () => {
    const nextHour = Date.now() + 60 * 60 * 1000;
    await queueSyncTask('UPDATE_DAILY_RECORD', makeRecord('2025-01-07', 'v1'));
    await hospitalDB.syncQueue
      .where('status')
      .equals('PENDING')
      .modify(task => {
        task.nextAttemptAt = nextHour;
      });

    await processSyncQueue();

    expect(vi.mocked(setDoc)).not.toHaveBeenCalled();
    const tasks = await hospitalDB.syncQueue.toArray();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].status).toBe('PENDING');
  });

  it('keeps transient network failures pending across prolonged intermittent outages and publishes once connectivity returns', async () => {
    const now = FIXED_NOW;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    vi.spyOn(Math, 'random').mockReturnValue(0);

    vi.mocked(setDoc).mockRejectedValue({
      code: 'unavailable',
      message: 'Service unavailable on satellite link',
    });

    await queueSyncTask('UPDATE_DAILY_RECORD', makeRecord('2025-01-09', 'v1'), {
      contexts: ['clinical'],
      origin: 'full_save_retry',
    });

    // Simulate > 10 minutes of intermittent failures (25 consecutive attempts) while browser reports online
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    for (let attempt = 0; attempt < 25; attempt++) {
      await hospitalDB.syncQueue
        .where('status')
        .equals('PENDING')
        .modify(task => {
          task.nextAttemptAt = 0;
        });
      await processSyncQueue();
    }

    const pendingTasks = await hospitalDB.syncQueue.toArray();
    expect(pendingTasks).toHaveLength(1);
    expect(pendingTasks[0].status).toBe('PENDING');
    expect(pendingTasks[0].retryCount).toBe(25);
    expect(pendingTasks[0].nextAttemptAt).toBe(now + 30_000);
    expect(logErrorSpy).not.toHaveBeenCalled();

    // Link recovers -> publishes cleanly without manual intervention
    vi.mocked(setDoc).mockResolvedValue(undefined);
    await hospitalDB.syncQueue
      .where('status')
      .equals('PENDING')
      .modify(task => {
        task.nextAttemptAt = 0;
      });
    await processSyncQueue();

    await expect(hospitalDB.syncQueue.toArray()).resolves.toHaveLength(0);
    vi.restoreAllMocks();
  });

  it('marks task as failed after exhausting max retries for non-connectivity retryable errors', async () => {
    vi.mocked(setDoc).mockRejectedValue({
      code: 'internal',
      message: 'Internal server error',
    });

    await queueSyncTask('UPDATE_DAILY_RECORD', makeRecord('2025-01-08', 'v1'), {
      contexts: ['clinical'],
      origin: 'full_save_retry',
    });

    for (let attempt = 0; attempt < 5; attempt++) {
      await hospitalDB.syncQueue
        .where('status')
        .equals('PENDING')
        .modify(task => {
          task.nextAttemptAt = 0;
        });
      await processSyncQueue();
    }

    const tasks = await hospitalDB.syncQueue.toArray();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].status).toBe('FAILED');
    expect(tasks[0].retryCount).toBe(5);
    expect(logErrorSpy).toHaveBeenCalledWith(
      'Sync task permanently failed',
      undefined,
      expect.objectContaining({
        type: 'UPDATE_DAILY_RECORD',
        retryCount: 5,
      })
    );
  });

  it('applies a lower retry budget to metadata-only tasks for non-connectivity retryable errors', async () => {
    vi.mocked(setDoc).mockRejectedValue({
      code: 'internal',
      message: 'Internal server error',
    });

    await queueSyncTask('UPDATE_DAILY_RECORD', makeRecord('2025-01-10', 'v1'), {
      contexts: ['metadata'],
      origin: 'partial_update_retry',
    });

    for (let attempt = 0; attempt < 3; attempt++) {
      await hospitalDB.syncQueue
        .where('status')
        .equals('PENDING')
        .modify(task => {
          task.nextAttemptAt = 0;
        });
      await processSyncQueue();
    }

    const tasks = await hospitalDB.syncQueue.toArray();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].status).toBe('FAILED');
    expect(tasks[0].retryCount).toBe(3);
    expect(tasks[0].recoveryPolicy).toBe('metadata_remote_priority');
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
