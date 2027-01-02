import { captureAuthoringSession } from '@/services/session/authoringSession';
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
    getRecordDocRef: vi.fn(() => ({ id: 'quarantine-test-doc-ref' })),
    sanitizeForFirestore: vi.fn(value => value),
  };
});

import { getDoc, setDoc } from 'firebase/firestore';
import {
  discardQuarantinedSyncTask,
  processSyncQueue,
  queueDailyRecordSyncTaskWithLocalRecord,
  retryQuarantinedSyncTask,
} from '@/services/storage/sync';
import { queueSyncTask } from '@/tests/support/syncQueueTestSupport';
import { resetSyncMutationIdentityForTests } from '@/services/storage/sync/syncMutationIdentity';
import type { DailyRecord } from '@/types/domain/dailyRecord';

/**
 * Cuarentena de píldoras venenosas y su recuperación: una tarea FAILED/CONFLICT
 * no reintenta sola, pero (1) una edición fresca del mismo registro la
 * SUPERSEDE (revive como PENDING con el payload nuevo, sin duplicar la key ni
 * bloquear la adopción autoritativa), y (2) el usuario puede reintentarla o
 * descartarla explícitamente desde el indicador de la barra.
 */
// Control Date only; preserve native timers and asynchronous I/O. The refused census days below are
// inside the nurse window: past it, a refusal releases the day (W14-H1B) and is neither reused nor
// retried.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-09-30T12:00:00.000Z'));
});
afterEach(() => vi.useRealTimers());

describe('storage/sync cuarentena y recuperación', () => {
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

  const failNextWriteWith = (error: unknown): void => {
    vi.mocked(setDoc).mockRejectedValueOnce(error);
  };

  const quarantineDailyRecordTask = async (date: string, error: unknown): Promise<void> => {
    failNextWriteWith(error);
    await queueSyncTask('UPDATE_DAILY_RECORD', makeRecord(date, 'v1'));
    await processSyncQueue();
  };

  let logErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    await hospitalDB.syncQueue.clear();
    await hospitalDB.dailyRecords.clear();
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

  it('una edición fresca supersede la tarea FAILED en vez de duplicarla', async () => {
    await quarantineDailyRecordTask('2026-09-29', {
      code: 'permission-denied',
      message: 'Missing or insufficient permissions',
    });
    expect((await hospitalDB.syncQueue.toArray())[0].status).toBe('FAILED');

    await queueSyncTask('UPDATE_DAILY_RECORD', makeRecord('2026-09-29', 'v2'));

    const tasks = await hospitalDB.syncQueue.toArray();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].status).toBe('PENDING');
    expect(tasks[0].retryCount).toBe(0);
    expect(tasks[0].lastErrorCode).toBeUndefined();
    expect((tasks[0].payload as DailyRecord).lastUpdated).toBe('v2');
  });

  it('una edición fresca también supersede la tarea CONFLICT', async () => {
    const conflictError = new Error('Concurrency conflict');
    conflictError.name = 'ConcurrencyError';
    await quarantineDailyRecordTask('2025-02-02', conflictError);
    expect((await hospitalDB.syncQueue.toArray())[0].status).toBe('CONFLICT');

    await queueSyncTask('UPDATE_DAILY_RECORD', makeRecord('2025-02-02', 'v2'));

    const tasks = await hospitalDB.syncQueue.toArray();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].status).toBe('PENDING');
    expect((tasks[0].payload as DailyRecord).lastUpdated).toBe('v2');
  });

  it('el guardado transaccional (registro + tarea) reutiliza la tarea en cuarentena', async () => {
    await quarantineDailyRecordTask('2026-09-30', {
      code: 'permission-denied',
      message: 'Missing or insufficient permissions',
    });
    // The quarantined write still holds the stored day, as it does in use.
    await hospitalDB.dailyRecords.put(makeRecord('2026-09-30', 'v1'));

    const result = await queueDailyRecordSyncTaskWithLocalRecord(
      makeRecord('2026-09-30', 'v2'),
      undefined,
      { authoringSession: captureAuthoringSession() }
    );

    expect(result).toMatchObject({ accepted: true, mode: 'reused' });
    const tasks = await hospitalDB.syncQueue.toArray();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].status).toBe('PENDING');
    expect((tasks[0].payload as DailyRecord).lastUpdated).toBe('v2');
  });

  it('retryQuarantinedSyncTask revive la tarea limpia; sobre una PENDING no hace nada', async () => {
    await quarantineDailyRecordTask('2026-10-01', {
      code: 'permission-denied',
      message: 'Missing or insufficient permissions',
    });
    const [failedTask] = await hospitalDB.syncQueue.toArray();
    await hospitalDB.syncQueue.update(failedTask.id!, {
      preOutboxHoldState: 'AWAITING_REMOTE_ACK',
      preOutboxHoldOwner: 'stale-writer',
      preOutboxHoldUntil: Date.now() + 60_000,
      preOutboxHoldReason: 'awaiting_remote_ack',
      preOutboxHoldHeartbeatAt: Date.now(),
    });

    await expect(retryQuarantinedSyncTask(failedTask.id!)).resolves.toBe(true);

    const [revived] = await hospitalDB.syncQueue.toArray();
    expect(revived.status).toBe('PENDING');
    expect(revived.retryCount).toBe(0);
    expect(revived.error).toBeUndefined();
    expect(revived.lastErrorCategory).toBeUndefined();
    expect(revived.preOutboxHoldState).toBeUndefined();
    expect(revived.preOutboxHoldUntil).toBeUndefined();
    expect(revived.preOutboxHoldHeartbeatAt).toBeUndefined();

    await expect(retryQuarantinedSyncTask(failedTask.id!)).resolves.toBe(false);
    expect((await hospitalDB.syncQueue.toArray())[0].status).toBe('PENDING');
  });

  it('discardQuarantinedSyncTask elimina solo tareas en cuarentena y libera su proyección para adoptar el servidor', async () => {
    const date = '2025-02-05';
    const local = makeRecord(date, 'v1');
    await hospitalDB.dailyRecords.put(local);
    await queueSyncTask('UPDATE_DAILY_RECORD', local);
    const [pendingTask] = await hospitalDB.syncQueue.toArray();

    await expect(discardQuarantinedSyncTask(pendingTask.id!)).resolves.toBe(false);
    expect(await hospitalDB.syncQueue.count()).toBe(1);

    failNextWriteWith({ code: 'permission-denied', message: 'denied' });
    await processSyncQueue();
    await expect(discardQuarantinedSyncTask(pendingTask.id!)).resolves.toBe(true);
    expect(await hospitalDB.syncQueue.count()).toBe(0);

    // Tras descartar, el día queda libre para adoptar una lectura confirmada y recibir ediciones nuevas.
    const { listDailyRecordProjectionHolders } =
      await import('@/services/storage/sync/dexieSyncQueueQuarantine');
    const { createDexieSyncQueueStore } =
      await import('@/services/storage/sync/dexieSyncQueueStore');
    expect(await listDailyRecordProjectionHolders(date)).toEqual([]);
    const confirmed = makeRecord(date, 'v2-confirmed');
    const reconcile = vi.fn();
    expect(
      await createDexieSyncQueueStore().adoptAuthoritativeDailyRecord?.(confirmed, null, reconcile)
    ).toMatchObject({ status: 'adopted' });
    expect(reconcile).not.toHaveBeenCalled();
    expect(await hospitalDB.dailyRecords.get(date)).toEqual(confirmed);
  });

  it('discardQuarantinedSyncTask conserva la tarea si falla el borrado en IndexedDB y no toca PROCESSING ni RETIRED', async () => {
    await quarantineDailyRecordTask('2025-02-07', {
      code: 'permission-denied',
      message: 'denied',
    });
    const [failedTask] = await hospitalDB.syncQueue.toArray();

    vi.spyOn(hospitalDB.syncQueue, 'delete').mockRejectedValueOnce(
      new Error('synthetic storage failure')
    );
    await expect(discardQuarantinedSyncTask(failedTask.id!)).resolves.toBe(false);
    expect(await hospitalDB.syncQueue.get(failedTask.id!)).toMatchObject({ status: 'FAILED' });

    for (const status of ['PROCESSING', 'RETIRED'] as const) {
      await hospitalDB.syncQueue.update(failedTask.id!, { status });
      await expect(discardQuarantinedSyncTask(failedTask.id!)).resolves.toBe(false);
      expect((await hospitalDB.syncQueue.get(failedTask.id!))?.status).toBe(status);
    }
  });

  it('un no-retryable queda registrado como fallo permanente desde el primer intento', async () => {
    await quarantineDailyRecordTask('2025-02-06', {
      code: 'permission-denied',
      message: 'Missing or insufficient permissions',
    });

    expect(logErrorSpy).toHaveBeenCalledWith(
      'Sync task permanently failed',
      undefined,
      expect.objectContaining({ type: 'UPDATE_DAILY_RECORD', retryCount: 0 })
    );
  });

  it('adoptAuthoritativeDailyRecord preserva cuarentena CONFLICT cuando una escritura directa en otra cama termina antes de ackLocalAfterRemote', async () => {
    const date = '2025-02-08';
    const local = makeRecord(date, '2025-02-08T10:00:00.000Z');
    await hospitalDB.dailyRecords.put(local);
    const taskId = await hospitalDB.syncQueue.add({
      opId: 'op-direct-write-over-conflict',
      type: 'UPDATE_DAILY_RECORD',
      key: `daily:${date}`,
      payload: local,
      timestamp: Date.now(),
      retryCount: 0,
      status: 'PENDING',
      preOutboxHoldState: 'AWAITING_REMOTE_ACK',
      conflictBeforeDirectWrite: {
        error: 'Conflicto en otra cama',
        lastErrorCode: 'field_changed_elsewhere',
        lastErrorCategory: 'conflict',
        lastErrorSeverity: 'high',
        lastErrorAction: 'review_conflict',
        lastErrorAt: 1234,
      },
      syncContract: {
        changedPaths: ['beds.R2.pathology', 'beds.R1.pathology'],
        mutationId: 'mut-r1',
      },
    });

    const confirmed = makeRecord(date, '2025-02-08T10:05:00.000Z');
    const { createDexieSyncQueueStore } =
      await import('@/services/storage/sync/dexieSyncQueueStore');
    const outcome = await createDexieSyncQueueStore().adoptAuthoritativeDailyRecord?.(
      confirmed,
      null,
      (_local, task) => ({
        record: confirmed,
        task: {
          ...task,
          payload: confirmed,
          status: 'PENDING',
          preOutboxHoldState: undefined,
          conflictBeforeDirectWrite: undefined,
          syncContract: { changedPaths: ['beds.R2.pathology'] },
        },
      })
    );

    expect(outcome).toMatchObject({ status: 'replaced' });
    const savedTask = await hospitalDB.syncQueue.get(taskId);
    expect(savedTask).toMatchObject({
      status: 'CONFLICT',
      lastErrorCode: 'field_changed_elsewhere',
      conflictBeforeDirectWrite: undefined,
      syncContract: { changedPaths: ['beds.R2.pathology'] },
    });
  });
});

// These fixtures mock Firestore setDoc, not the callable transport.
// Pin their legacy lane even when release verification inherits enforced mode.
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
