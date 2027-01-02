// @vitest-environment jsdom
import { captureAuthoringSession } from '@/services/session/authoringSession';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import * as authorityClient from '@/services/storage/firestore/dailyRecordAuthorityCallableClient';
import { createDexieSyncQueueStore } from '@/services/storage/sync/dexieSyncQueueStore';
import { createDailyRecordSyncQueueActions } from '@/services/storage/sync/publicDailyRecordSyncQueueActions';
import { spyAuthorityCallableWithSetDoc } from './singleAttemptFirestoreTransactionMock';
import type { SyncTask } from '@/services/storage/syncQueueTypes';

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
    getRecordDocRef: vi.fn(() => ({ id: 'sync-pre-outbox-doc-ref' })),
    sanitizeForFirestore: vi.fn(value => value),
  };
});

import { getDoc, setDoc } from 'firebase/firestore';
import {
  ackDailyRecordSyncTask,
  queueDailyRecordSyncTaskWithLocalRecord,
  releaseDailyRecordPreOutboxHold,
  renewDailyRecordPreOutboxHold,
} from '@/services/storage/sync';
import { queueSyncTask } from '@/tests/support/syncQueueTestSupport';
import { DAILY_RECORD_STORE_CHANGED_EVENT } from '@/services/storage/indexeddb/indexedDbRecordEvents';
import { STORAGE_KEY } from '@/services/storage/localpersistence/localPersistenceService';
import { resetSyncMutationIdentityForTests } from '@/services/storage/sync/syncMutationIdentity';
import type { DailyRecord } from '@/types/domain/dailyRecord';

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

describe('storage/sync pre-outbox guarantees', () => {
  const ACTIVE_HOLD_NOW_MS = 1_000;
  const ACTIVE_HOLD_DURATION_MS = 5_000;

  beforeEach(async () => {
    await hospitalDB.syncQueue.clear();
    await hospitalDB.dailyRecords.clear();
    localStorage.clear();
    window.__HHR_E2E_OVERRIDE__ = {};
    resetSyncMutationIdentityForTests();
    vi.clearAllMocks();
    spyAuthorityCallableWithSetDoc(authorityClient);
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
  });

  it('merges semantic changedPaths when a pending daily task is reused', async () => {
    await queueSyncTask(
      'UPDATE_DAILY_RECORD',
      makeRecord('2025-01-16', '2025-01-16T10:00:00.000Z'),
      {
        contexts: ['clinical'],
        origin: 'partial_update_retry',
        syncContract: {
          expectedVersion: '2025-01-16T09:55:00.000Z',
          changedPaths: ['beds.R1.pathology'],
          mutationId: 'mutation-first',
        },
      }
    );
    await queueSyncTask(
      'UPDATE_DAILY_RECORD',
      makeRecord('2025-01-16', '2025-01-16T10:05:00.000Z'),
      {
        contexts: ['handoff'],
        origin: 'partial_update_retry',
        syncContract: {
          expectedVersion: '2025-01-16T09:55:00.000Z',
          changedPaths: ['beds.R1.handoffNoteDayShift'],
          mutationId: 'mutation-second',
        },
      }
    );

    const [task] = await hospitalDB.syncQueue.toArray();

    expect(task.syncContract).toEqual(
      expect.objectContaining({
        changedPaths: ['beds.R1.pathology', 'beds.R1.handoffNoteDayShift'],
        mutationId: 'mutation-second',
        mutationIds: ['mutation-first', 'mutation-second'],
        recordRevision: '2025-01-16T10:05:00.000Z',
      })
    );
  });

  it('keeps pre-outbox tasks pending until direct remote write ack removes the matching mutation', async () => {
    const record = makeRecord('2025-01-17', '2025-01-17T10:00:00.000Z');
    const syncContract = {
      expectedVersion: '2025-01-17T09:55:00.000Z',
      changedPaths: ['*'],
      mutationId: 'mutation-direct-save',
    };
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });

    const result = await queueDailyRecordSyncTaskWithLocalRecord(
      record,
      {
        contexts: ['clinical', 'staffing', 'movements', 'handoff', 'metadata'],
        origin: 'direct_queue',
        syncContract,
      },
      { authoringSession: captureAuthoringSession(), deferProcessing: true }
    );

    expect(result).toMatchObject({ accepted: true, mode: 'created' });
    expect(setDoc).not.toHaveBeenCalled();
    await expect(hospitalDB.syncQueue.toArray()).resolves.toHaveLength(1);

    await expect(ackDailyRecordSyncTask(record, syncContract)).resolves.toBe(true);
    await expect(hospitalDB.syncQueue.toArray()).resolves.toHaveLength(0);
  });

  it('keeps a confirmed direct patch in its compacted task with the sent values as their base', async () => {
    const date = '2025-01-17';
    const queue = (marker: string, changedPaths: string[], mutationId: string) =>
      queueSyncTask('UPDATE_DAILY_RECORD', makeRecord(date, marker), {
        contexts: ['handoff'],
        origin: 'direct_queue',
        syncContract: { expectedVersion: '2025-01-17T09:55:00.000Z', changedPaths, mutationId },
      });
    await queue('2025-01-17T10:00:00.000Z', ['handoffNovedadesNightShift'], 'mutation-offline');
    await queue('2025-01-17T10:05:00.000Z', ['handoffNovedadesDayShift'], 'mutation-direct');
    const [compacted] = await hospitalDB.syncQueue.toArray();
    await hospitalDB.syncQueue.update(compacted.id!, {
      patchBaseValues: {
        handoffNovedadesNightShift: 'NOCHE BASE',
        handoffNovedadesDayShift: 'DIA BASE',
      },
    });

    const sent = {
      ...makeRecord(date, '2025-01-17T10:05:00.000Z'),
      handoffNovedadesDayShift: 'B2',
      handoffNovedadesNightShift: 'B1',
    };
    const acknowledged = await ackDailyRecordSyncTask(sent, {
      changedPaths: ['handoffNovedadesDayShift', 'medicalHandoffNovedades'],
      mutationId: 'mutation-direct',
    });

    // The other mutation is still unsent: the task stays, and its field keeps its own base.
    expect(acknowledged).toBe(false);
    const [task] = await hospitalDB.syncQueue.toArray();
    expect(task.patchBaseValues).toEqual({
      handoffNovedadesNightShift: 'NOCHE BASE',
      handoffNovedadesDayShift: 'B2',
    });
    expect(task.preOutboxHoldState).toBeUndefined();
  });

  it('rebases a confirmed patch that another tab’s confirmed command folded into a newer task identity', async () => {
    const date = '2025-01-17';
    await queueSyncTask('UPDATE_DAILY_RECORD', makeRecord(date, '2025-01-17T10:00:00.000Z'), {
      contexts: ['handoff'],
      origin: 'direct_queue',
      syncContract: {
        expectedVersion: '2025-01-17T09:55:00.000Z',
        changedPaths: ['handoffNovedadesDayShift'],
        mutationId: 'mutation-rebuilt',
      },
    });
    const [task] = await hospitalDB.syncQueue.toArray();
    await hospitalDB.syncQueue.update(task.id!, {
      patchBaseValues: { handoffNovedadesDayShift: 'DIA BASE' },
      preOutboxHoldState: 'AWAITING_REMOTE_ACK',
      syncContract: {
        ...task.syncContract,
        mutationIds: ['mutation-bed', 'mutation-direct', 'mutation-rebuilt'],
      },
    });

    await ackDailyRecordSyncTask(
      { ...makeRecord(date, '2025-01-17T10:05:00.000Z'), handoffNovedadesDayShift: 'B2' },
      { changedPaths: ['handoffNovedadesDayShift'], mutationId: 'mutation-direct' }
    );

    // Its field takes the confirmed text as base; the hold stays with the task's newest write.
    const [rebased] = await hospitalDB.syncQueue.toArray();
    expect(rebased.patchBaseValues).toEqual({ handoffNovedadesDayShift: 'B2' });
    expect(rebased.preOutboxHoldState).toBe('AWAITING_REMOTE_ACK');
  });

  it('holds pre-outbox tasks so another worker cannot process them immediately', async () => {
    const record = makeRecord('2025-01-18', '2025-01-18T10:00:00.000Z');
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });

    await queueDailyRecordSyncTaskWithLocalRecord(
      record,
      {
        contexts: ['clinical'],
        origin: 'direct_queue',
        syncContract: {
          expectedVersion: '2025-01-18T09:55:00.000Z',
          changedPaths: ['beds.R1.pathology'],
          mutationId: 'mutation-held-direct-save',
        },
      },
      {
        authoringSession: captureAuthoringSession(),
        deferProcessing: true,
        holdForMs: ACTIVE_HOLD_DURATION_MS,
      }
    );

    const [task] = await hospitalDB.syncQueue.toArray();
    expect(task.nextAttemptAt || 0).toBeGreaterThan(ACTIVE_HOLD_NOW_MS);

    const { processSyncQueue } = await import('@/services/storage/sync');
    await processSyncQueue();

    expect(setDoc).not.toHaveBeenCalled();
    await expect(hospitalDB.syncQueue.toArray()).resolves.toHaveLength(1);
  });

  it('uses an explicit pre-outbox remote-ack hold that can be released after remote failure', async () => {
    const record = makeRecord('2025-01-20', '2025-01-20T10:00:00.000Z');
    const syncContract = {
      expectedVersion: '2025-01-20T09:55:00.000Z',
      changedPaths: ['beds.R1.pathology'],
      mutationId: 'mutation-explicit-hold',
      tabId: 'tab-direct-writer',
    };
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });

    await queueDailyRecordSyncTaskWithLocalRecord(
      record,
      {
        contexts: ['clinical'],
        origin: 'direct_queue',
        syncContract,
      },
      {
        authoringSession: captureAuthoringSession(),
        deferProcessing: true,
        holdForMs: 60_000,
        preOutboxHoldOwner: 'tab-direct-writer',
        preOutboxHoldReason: 'awaiting_remote_ack',
      }
    );

    await hospitalDB.syncQueue
      .where('status')
      .equals('PENDING')
      .modify(task => {
        task.nextAttemptAt = 0;
      });

    await (await import('@/services/storage/sync')).processSyncQueue();
    expect(setDoc).not.toHaveBeenCalled();

    const [heldTask] = await hospitalDB.syncQueue.toArray();
    expect(heldTask.preOutboxHoldOwner).toBe('tab-direct-writer');
    expect(heldTask.preOutboxHoldReason).toBe('awaiting_remote_ack');
    expect(heldTask.preOutboxHoldUntil || 0).toBeGreaterThan(ACTIVE_HOLD_NOW_MS);

    await expect(releaseDailyRecordPreOutboxHold(record, syncContract)).resolves.toBe(true);

    const [releasedTask] = await hospitalDB.syncQueue.toArray();
    expect(releasedTask.preOutboxHoldOwner).toBeUndefined();
    expect(releasedTask.preOutboxHoldUntil).toBeUndefined();

    await vi.waitFor(() => expect(setDoc).toHaveBeenCalledTimes(1));
    await vi.waitFor(async () => expect(await hospitalDB.syncQueue.toArray()).toHaveLength(0));
  });

  it.each([
    'released',
    'absent',
    'other_owner',
    'other_mutation',
    'FAILED',
    'CONFLICT',
    'PROCESSING',
    'RETIRED',
    'store_error',
  ] as const)('wakes only after an effective public hold release (%s)', async outcome => {
    const record = makeRecord('2026-10-29', '2026-10-29T10:00:00.000Z');
    const syncContract = { mutationId: 'synthetic-held-mutation' };
    const row: SyncTask = {
      opId: 'synthetic-held-operation',
      type: 'UPDATE_DAILY_RECORD',
      key: `daily:${record.date}`,
      payload: record,
      timestamp: 1,
      retryCount: 0,
      status:
        outcome === 'FAILED' ||
        outcome === 'CONFLICT' ||
        outcome === 'PROCESSING' ||
        outcome === 'RETIRED'
          ? outcome
          : 'PENDING',
      ownerKey: outcome === 'other_owner' ? 'synthetic-other-owner' : 'synthetic-owner',
      syncContract,
      nextAttemptAt: 60_000,
      preOutboxHoldState: 'AWAITING_REMOTE_ACK',
      preOutboxHoldOwner: 'synthetic-tab',
      preOutboxHoldUntil: 60_000,
      preOutboxHoldHeartbeatAt: 1,
      preOutboxHoldReason: 'awaiting_remote_ack',
    };
    if (outcome !== 'absent') await hospitalDB.syncQueue.add(row);
    const before = await hospitalDB.syncQueue.toArray();
    const store = createDexieSyncQueueStore();
    if (outcome === 'store_error') {
      vi.spyOn(store, 'releasePreOutboxHoldByKey').mockRejectedValueOnce(
        new Error('Synthetic release failure')
      );
    }
    const triggerProcessing = vi.fn();
    const actions = createDailyRecordSyncQueueActions({
      ensureReady: async () => {},
      store,
      getOwnerKey: () => 'synthetic-owner',
      logger: { warn: vi.fn() },
      replacePendingTask: async () => false,
      triggerProcessing,
    });
    const released = await actions.releaseDailyRecordPreOutboxHold(
      record,
      outcome === 'other_mutation' ? { mutationId: 'synthetic-other-mutation' } : syncContract
    );
    expect(released).toBe(outcome === 'released');
    expect(triggerProcessing).toHaveBeenCalledTimes(outcome === 'released' ? 1 : 0);
    expect(await hospitalDB.syncQueue.toArray()).toEqual(
      outcome === 'released'
        ? before.map(task => ({
            ...task,
            nextAttemptAt: 0,
            preOutboxHoldState: undefined,
            preOutboxHoldOwner: undefined,
            preOutboxHoldUntil: undefined,
            preOutboxHoldHeartbeatAt: undefined,
            preOutboxHoldReason: undefined,
          }))
        : before
    );
  });

  it('renews an active pre-outbox remote-ack hold only for the owning mutation', async () => {
    const record = makeRecord('2025-01-22', '2025-01-22T10:00:00.000Z');
    const syncContract = {
      expectedVersion: '2025-01-22T09:55:00.000Z',
      changedPaths: ['beds.R1.pathology'],
      mutationId: 'mutation-renewable-hold',
      tabId: 'tab-direct-writer',
    };
    const nowSpy = vi.spyOn(Date, 'now');
    nowSpy.mockReturnValue(1_000);

    await queueDailyRecordSyncTaskWithLocalRecord(
      record,
      {
        contexts: ['clinical'],
        origin: 'direct_queue',
        syncContract,
      },
      {
        authoringSession: captureAuthoringSession(),
        deferProcessing: true,
        holdForMs: 5_000,
        preOutboxHoldOwner: 'tab-direct-writer',
        preOutboxHoldReason: 'awaiting_remote_ack',
      }
    );

    nowSpy.mockReturnValue(2_000);
    await expect(renewDailyRecordPreOutboxHold(record, syncContract, 5_000)).resolves.toBe(true);

    const [renewedTask] = await hospitalDB.syncQueue.toArray();
    expect(renewedTask).toMatchObject({
      preOutboxHoldState: 'AWAITING_REMOTE_ACK',
      preOutboxHoldOwner: 'tab-direct-writer',
      preOutboxHoldHeartbeatAt: 2_000,
      preOutboxHoldUntil: 7_000,
      nextAttemptAt: 7_000,
    });

    nowSpy.mockRestore();
  });

  it('does not renew an expired pre-outbox hold so normal recovery can claim it', async () => {
    const record = makeRecord('2025-01-23', '2025-01-23T10:00:00.000Z');
    const syncContract = {
      expectedVersion: '2025-01-23T09:55:00.000Z',
      changedPaths: ['beds.R1.pathology'],
      mutationId: 'mutation-expired-hold',
      tabId: 'tab-direct-writer',
    };
    const nowSpy = vi.spyOn(Date, 'now');
    nowSpy.mockReturnValue(1_000);

    await queueDailyRecordSyncTaskWithLocalRecord(
      record,
      {
        contexts: ['clinical'],
        origin: 'direct_queue',
        syncContract,
      },
      {
        authoringSession: captureAuthoringSession(),
        deferProcessing: true,
        holdForMs: 5_000,
        preOutboxHoldOwner: 'tab-direct-writer',
        preOutboxHoldReason: 'awaiting_remote_ack',
      }
    );

    nowSpy.mockReturnValue(10_000);
    await expect(renewDailyRecordPreOutboxHold(record, syncContract, 5_000)).resolves.toBe(false);

    nowSpy.mockRestore();

    const { processSyncQueue } = await import('@/services/storage/sync');
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    await processSyncQueue();

    expect(setDoc).toHaveBeenCalledTimes(1);
    await expect(hospitalDB.syncQueue.toArray()).resolves.toHaveLength(0);
  });

  it('drains the outbox without rewriting when remote already has the same mutationId', async () => {
    const record = makeRecord('2025-01-19', '2025-01-19T10:00:00.000Z');
    vi.mocked(getDoc).mockResolvedValue({
      exists: () => true,
      data: () => ({
        ...record,
        lastUpdated: '2025-01-19T10:05:00.000Z',
        meta: {
          revision: 3,
          lastMutationId: 'mutation-already-applied',
          lastChangedPaths: ['beds.R1.pathology'],
        },
      }),
    } as Awaited<ReturnType<typeof getDoc>>);

    await queueDailyRecordSyncTaskWithLocalRecord(
      record,
      {
        contexts: ['clinical'],
        origin: 'direct_queue',
        syncContract: {
          expectedVersion: '2025-01-19T09:55:00.000Z',
          changedPaths: ['beds.R1.pathology'],
          mutationId: 'mutation-already-applied',
        },
      },
      { authoringSession: captureAuthoringSession() }
    );

    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    const { processSyncQueue } = await import('@/services/storage/sync');
    await processSyncQueue();

    expect(setDoc).not.toHaveBeenCalled();
    await expect(hospitalDB.syncQueue.toArray()).resolves.toHaveLength(0);
  });

  it('emits the same local persistence signals as strict record saves', async () => {
    const record = makeRecord('2025-01-21', '2025-01-21T10:00:00.000Z');
    const storeChanges: Array<{ operation: string; dates?: string[] }> = [];
    const onStoreChange = (event: Event) => {
      storeChanges.push((event as CustomEvent<{ operation: string; dates?: string[] }>).detail);
    };

    window.addEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, onStoreChange);
    try {
      const result = await queueDailyRecordSyncTaskWithLocalRecord(
        record,
        {
          contexts: ['clinical'],
          origin: 'direct_queue',
          syncContract: {
            expectedVersion: '2025-01-21T09:55:00.000Z',
            changedPaths: ['beds.R1.pathology'],
            mutationId: 'mutation-local-signals',
          },
        },
        { authoringSession: captureAuthoringSession(), deferProcessing: true }
      );

      expect(result).toMatchObject({ accepted: true, mode: 'created' });
      expect(storeChanges).toContainEqual({
        operation: 'save',
        dates: ['2025-01-21'],
        hasPatientDataByDate: { '2025-01-21': false },
      });
      expect(JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}')).toMatchObject({
        '2025-01-21': { lastUpdated: '2025-01-21T10:00:00.000Z' },
      });
      expect(window.__HHR_E2E_OVERRIDE__?.['2025-01-21']).toMatchObject({
        lastUpdated: '2025-01-21T10:00:00.000Z',
      });
    } finally {
      window.removeEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, onStoreChange);
    }
  });

  it('restores held CONFLICT on offline hold release (W20-Q1) and prunes confirmed paths on ack', async () => {
    const store = createDexieSyncQueueStore();
    const payload = makeRecord('2025-01-22', '2025-01-22T10:00:00.000Z');
    payload.handoffNovedadesDayShift = 'CONFLICTING DAY';
    payload.handoffNovedadesNightShift = 'NEW NIGHT';

    const id = await hospitalDB.syncQueue.add({
      opId: 'op-conflict-hold-offline',
      ownerKey: 'synthetic-owner',
      type: 'UPDATE_DAILY_RECORD',
      key: 'daily:2025-01-22',
      payload,
      timestamp: 1,
      retryCount: 0,
      status: 'PENDING',
      preOutboxHoldState: 'AWAITING_REMOTE_ACK',
      preOutboxHoldOwner: 'tab-1',
      preOutboxHoldUntil: 60_000,
      conflictBeforeDirectWrite: {
        error: 'El campo cambió en otro equipo.',
        lastErrorCode: 'field_changed_elsewhere',
        lastErrorCategory: 'conflict',
        lastErrorSeverity: 'high',
        lastErrorAction: 'review_conflict',
        lastErrorAt: 100,
      },
      patchBaseValues: {
        handoffNovedadesDayShift: 'BASE DAY',
        handoffNovedadesNightShift: 'BASE NIGHT',
      },
      syncContract: {
        mutationId: 'mut-night',
        mutationIds: ['mut-day', 'mut-night'],
        changedPaths: ['handoffNovedadesDayShift', 'handoffNovedadesNightShift'],
      },
    });

    // Offline failure (confirmedValues = {}) must restore CONFLICT instead of leaving PENDING
    await expect(
      store.releasePreOutboxHoldByKey(
        'UPDATE_DAILY_RECORD',
        'daily:2025-01-22',
        'synthetic-owner',
        'mut-night',
        {}
      )
    ).resolves.toBe(true);
    const afterOffline = await hospitalDB.syncQueue.get(id);
    expect(afterOffline).toMatchObject({
      status: 'CONFLICT',
      lastErrorCode: 'field_changed_elsewhere',
    });
    expect(afterOffline?.conflictBeforeDirectWrite).toBeUndefined();

    // Put back under hold and simulate server confirmation of handoffNovedadesNightShift:
    // confirmed path must be pruned from changedPaths and patchBaseValues while CONFLICT returns.
    await hospitalDB.syncQueue.update(id, {
      status: 'PENDING',
      preOutboxHoldState: 'AWAITING_REMOTE_ACK',
      conflictBeforeDirectWrite: {
        error: 'El campo cambió en otro equipo.',
        lastErrorCode: 'field_changed_elsewhere',
        lastErrorCategory: 'conflict',
        lastErrorSeverity: 'high',
        lastErrorAction: 'review_conflict',
        lastErrorAt: 100,
      },
    });
    await expect(
      store.releasePreOutboxHoldByKey(
        'UPDATE_DAILY_RECORD',
        'daily:2025-01-22',
        'synthetic-owner',
        'mut-night',
        { handoffNovedadesNightShift: 'NEW NIGHT' }
      )
    ).resolves.toBe(true);
    const afterAck = await hospitalDB.syncQueue.get(id);
    expect(afterAck).toMatchObject({
      status: 'CONFLICT',
      lastErrorCode: 'field_changed_elsewhere',
      patchBaseValues: { handoffNovedadesDayShift: 'BASE DAY' },
      syncContract: expect.objectContaining({
        changedPaths: ['handoffNovedadesDayShift'],
      }),
    });
  });
});

// Legacy setDoc fixture, independent of release build configuration.
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
