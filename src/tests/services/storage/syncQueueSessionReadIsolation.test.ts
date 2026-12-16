// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { asDexieDatabase } from '@/tests/helpers/dexieTestDatabase';
import { SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import {
  getSyncQueueAlertCounts,
  getSyncQueueTelemetry,
  listRecentSyncQueueOperations,
} from '@/services/storage/sync';
import * as telemetryRecorder from '@/services/observability/operationalTelemetryRecorder';
import type { SyncTask } from '@/services/storage/syncQueueTypes';

const OWNER_A = 'user:synthetic-reader-a';
const OWNER_B = 'user:synthetic-reader-b';
const taskA: SyncTask = {
  opId: 'synthetic-reader-a',
  type: 'UPDATE_DAILY_RECORD',
  key: 'daily:2026-10-20',
  ownerKey: OWNER_A,
  timestamp: 1,
  retryCount: 0,
  status: 'FAILED',
  contexts: ['clinical'],
  payload: { date: '2026-10-20', synthetic: true },
};
const taskB: SyncTask = {
  ...taskA,
  opId: 'synthetic-reader-b',
  key: 'daily:2026-10-21',
  ownerKey: OWNER_B,
  timestamp: 2,
  status: 'PENDING',
  contexts: ['staffing'],
  payload: { date: '2026-10-21', synthetic: true },
};
const enter = (owner: string | null, generation: string | null) => {
  if (owner) localStorage.setItem(SESSION_OWNER_KEY, owner);
  else localStorage.removeItem(SESSION_OWNER_KEY);
  setSessionGeneration(generation);
};

const duringRead = async <T>(change: () => void, read: () => Promise<T>): Promise<T> => {
  let changed = false;
  const hook = (task: SyncTask) => {
    if (!changed) {
      changed = true;
      change();
    }
    return task;
  };
  asDexieDatabase(hospitalDB).syncQueue.hook('reading', hook);
  try {
    const result = await read();
    expect(changed).toBe(true);
    return result;
  } finally {
    asDexieDatabase(hospitalDB).syncQueue.hook('reading').unsubscribe(hook);
  }
};

beforeEach(async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  await hospitalDB.syncQueue.clear();
  await hospitalDB.syncQueue.bulkAdd([taskA, taskB]);
  enter(OWNER_A, 'synthetic-session-a');
});
afterEach(() => {
  enter(null, null);
  vi.restoreAllMocks();
});

describe('sync queue reads across session changes', () => {
  it('rejects a stale page even if the original session returns during the read', async () => {
    await expect(
      duringRead(
        () => {
          enter(null, null);
          enter(OWNER_A, 'synthetic-session-a');
        },
        () => listRecentSyncQueueOperations(5)
      )
    ).rejects.toThrow('sesión');
    expect((await listRecentSyncQueueOperations(5)).map(task => task.key)).toEqual([taskA.key]);
  });

  it.each([
    ['another owner', OWNER_B, 'synthetic-session-b'],
    ['logout', null, null],
    ['a new session of the same owner', OWNER_A, 'synthetic-session-a-new'],
  ])('does not label old telemetry as current after %s', async (_, owner, generation) => {
    const telemetry = await duringRead(() => enter(owner, generation), getSyncQueueTelemetry);
    expect(telemetry).toMatchObject({
      readState: 'unavailable',
      ownerKey: owner,
      pending: 0,
      failed: 0,
      conflict: 0,
    });
    expect(await hospitalDB.syncQueue.count()).toBe(2);
    const current = await getSyncQueueTelemetry();
    expect(current.readState).toBe('ok');
    if (owner === OWNER_B) expect(current).toMatchObject({ pending: 1, failed: 0, conflict: 0 });
  });

  it.each([
    [OWNER_B, 'synthetic-session-b'],
    [OWNER_A, 'synthetic-session-a-new'],
  ])(
    'rejects the old operations page when its session changes to %s',
    async (owner, generation) => {
      await expect(
        duringRead(
          () => enter(owner, generation),
          () => listRecentSyncQueueOperations(5)
        )
      ).rejects.toThrow('sesión');
      const operations = await listRecentSyncQueueOperations(5);
      expect(operations.map(task => task.key)).toEqual([owner === OWNER_A ? taskA.key : taskB.key]);
    }
  );

  it('discards an indexed alert count when a new person takes over before it resolves', async () => {
    expect(await getSyncQueueAlertCounts()).toEqual({ failed: 1, conflict: 0 });
    const pending = getSyncQueueAlertCounts();
    enter(OWNER_B, 'synthetic-session-b');
    expect(await pending).toEqual({ failed: 0, conflict: 0 });
    expect(await getSyncQueueAlertCounts()).toEqual({ failed: 0, conflict: 0 });
  });

  it('does not emit failed operational telemetry alerts when any sync queue read sees a session change', async () => {
    const telemetrySpy = vi.spyOn(telemetryRecorder, 'recordOperationalTelemetry');

    await duringRead(() => enter(OWNER_B, 'synthetic-session-b'), getSyncQueueTelemetry);
    enter(OWNER_A, 'synthetic-session-a');
    await expect(
      duringRead(
        () => enter(OWNER_B, 'synthetic-session-b'),
        () => listRecentSyncQueueOperations(5)
      )
    ).rejects.toThrow('sesión');
    enter(OWNER_A, 'synthetic-session-a');
    const pending = getSyncQueueAlertCounts();
    enter(OWNER_B, 'synthetic-session-b');
    await pending;

    expect(telemetrySpy).not.toHaveBeenCalled();
  });
});
