import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { createDexieSyncQueueStore } from '@/services/storage/sync/dexieSyncQueueStore';
import { createSyncQueueEngine } from '@/services/storage/sync/syncQueueEngine';
import type { SyncTask } from '@/services/storage/syncQueueTypes';

const createEngine = (
  run: (task: SyncTask) => Promise<void>,
  isOnline = () => true,
  owner: string | null = null
) =>
  createSyncQueueEngine({
    store: createDexieSyncQueueStore(),
    runtime: { isOnline, getOwnerKey: () => owner, onOnline: () => undefined },
    transport: { run },
    batchSize: 25,
    maxPendingTasks: 100,
    maxRetries: 3,
    baseRetryDelayMs: 1000,
    maxRetryDelayMs: 30_000,
  });

const seedTasks = async (ownerKey?: string) => {
  for (let index = 1; index <= 2; index += 1) {
    await hospitalDB.syncQueue.add({
      ownerKey,
      type: 'UPDATE_DAILY_RECORD',
      payload: { date: `2026-09-0${index}` },
      timestamp: index,
      retryCount: 0,
      status: 'PENDING',
      opId: `dispatch-${index}`,
      key: `daily:2026-09-0${index}`,
    });
  }
};

describe('sync queue dispatch ownership', () => {
  beforeEach(async () => {
    await hospitalDB.syncQueue.clear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('drains a simulated 12-hour shift across two tabs, repeated cuts and a change of author', async () => {
    let now = 100_000,
      online = true,
      owner = 'user:day';
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const sent: number[] = [];
    const dispatch = async (task: SyncTask) => {
      expect(task.ownerKey).toBe(owner);
      sent.push(task.id!);
      online = false;
    };
    const tab = () => createEngine(dispatch, () => online, owner);
    for (const author of ['user:day', 'user:night']) {
      owner = author;
      const first = tab(),
        second = tab();
      for (let hour = 0; hour < 6; hour++) {
        await seedTasks(owner);
        online = true;
        await first.processQueue();
        expect((await second.getTelemetry()).pending).toBe(1);
        online = true;
        await Promise.all([first.processQueue(), second.processQueue()]);
        expect(await hospitalDB.syncQueue.count()).toBe(0);
        now += 3_600_000;
      }
    }
    expect(sent).toHaveLength(24);
    expect(new Set(sent).size).toBe(24);
  });

  it('leaves unsent work available immediately if the connection drops during a batch', async () => {
    await seedTasks();
    let online = true;
    const sent: string[] = [];
    const worker = createEngine(
      async task => {
        sent.push(task.opId!);
        online = false;
      },
      () => online
    );
    await worker.processQueue();
    expect(sent).toEqual(['dispatch-1']);
    expect(await hospitalDB.syncQueue.toArray()).toMatchObject([
      { opId: 'dispatch-2', status: 'PENDING', retryCount: 0 },
    ]);
    online = true;
    await worker.processQueue();
    expect(sent).toEqual(['dispatch-1', 'dispatch-2']);
    expect(await hospitalDB.syncQueue.count()).toBe(0);
  });
  it('does not automatically claim or send work while offline', async () => {
    await seedTasks();
    const run = vi.fn();
    createEngine(run, () => false).triggerProcessing();
    expect(run).not.toHaveBeenCalled();
    expect(await hospitalDB.syncQueue.where('status').equals('PENDING').count()).toBe(2);
  });

  it('keeps a reclaimed task owned by the other tab when the first tab goes offline', async () => {
    let online = true;
    await seedTasks();
    const engine = createEngine(
      async () => {
        const later = Date.now() + 60000;
        await createDexieSyncQueueStore().claimReadyPending(later, 2, null, {
          leaseOwner: 'other',
          leaseUntil: later + 30000,
          attemptId: 'second',
        });
        online = false;
      },
      () => online
    );
    await engine.processQueue();
    const tasks = await hospitalDB.syncQueue.toArray();
    expect(tasks).toHaveLength(2);
    for (const task of tasks)
      expect(task).toMatchObject({
        status: 'PROCESSING',
        leaseOwner: 'other',
        attemptId: 'second',
      });
  });

  it('picks up a general wakeup received during a nursing-only flush', async () => {
    await seedTasks();
    await hospitalDB.syncQueue.toCollection().modify({ ownerKey: 'user:demo' });
    const [first] = await hospitalDB.syncQueue.toArray();
    await hospitalDB.syncQueue.update(first.id!, {
      syncContract: { changedPaths: ['handoffNovedadesDayShift'] },
    });
    const sent: string[] = [];
    const engine = createEngine(
      async task => {
        sent.push(task.opId!);
        if (sent.length === 1) engine.triggerProcessing();
      },
      () => true,
      'user:demo'
    );
    await engine.processQueue({ nursingHandoffOnly: true });
    await vi.waitFor(async () => expect(await hospitalDB.syncQueue.count()).toBe(0));
    expect(sent).toEqual(['dispatch-1', 'dispatch-2']);
  });

  it('renews the lease of each unstarted task after a slow preceding transport', async () => {
    let now = 100_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    await seedTasks();
    const transported: string[] = [];
    const engine = createEngine(async task => {
      expect(task.leaseUntil).toBe(now + 30_000);
      expect((await hospitalDB.syncQueue.get(task.id!))?.leaseUntil).toBe(now + 30_000);
      transported.push(task.opId!);
      now += 31_000;
    });
    await engine.processQueue();
    expect(transported).toEqual(['dispatch-1', 'dispatch-2']);
    expect(await hospitalDB.syncQueue.count()).toBe(0);
  });

  it('does not dispatch the batch tail after another tab reclaimed the expired lease', async () => {
    let now = 100_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    await seedTasks();
    const transportedA: string[] = [];
    const transportedB: string[] = [];
    const workerB = createEngine(async task => {
      transportedB.push(task.opId!);
    });
    const workerA = createEngine(async task => {
      transportedA.push(task.opId!);
      now += 31_000;
      await workerB.processQueue();
    });
    await workerA.processQueue();
    // The already-running operation retains the existing at-least-once contract;
    // its idempotency and stale completion fence are unchanged. The tail is not replayed.
    expect(transportedA).toEqual(['dispatch-1']);
    expect(transportedB).toEqual(['dispatch-1', 'dispatch-2']);
    expect(await hospitalDB.syncQueue.count()).toBe(0);
  });

  it('produces zero unhandledrejection events when transport rejects after processQueue is aborted', async () => {
    await seedTasks();
    let rejectRun!: (reason?: unknown) => void;
    const abort = new AbortController();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const engine = createEngine(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectRun = reject;
            abort.abort();
          })
      );
      await engine.processQueue({ signal: abort.signal });
      rejectRun(new Error('La sesión del envío cambió.'));
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('runs a follow-up pass when triggerProcessing is called while a pass is already in flight', async () => {
    await hospitalDB.syncQueue.add({
      type: 'UPDATE_DAILY_RECORD',
      payload: { date: '2026-09-01' },
      timestamp: 1,
      retryCount: 0,
      status: 'PENDING',
      opId: 'first-task',
      key: 'daily:2026-09-01',
    });

    const transported: string[] = [];
    const engine = createEngine(async task => {
      transported.push(task.opId!);
      if (task.opId === 'first-task') {
        await hospitalDB.syncQueue.add({
          type: 'UPDATE_DAILY_RECORD',
          payload: { date: '2026-09-02' },
          timestamp: 2,
          retryCount: 0,
          status: 'PENDING',
          opId: 'late-task',
          key: 'daily:2026-09-02',
        });
        // Trigger arrives mid-flight while isProcessing is true; must schedule follow-up pass.
        engine.triggerProcessing();
      }
    });

    await engine.processQueue();
    expect(transported).toEqual(['first-task', 'late-task']);
    expect(await hospitalDB.syncQueue.count()).toBe(0);
  });

  it('heartbeats the active task lease during a long transport so another tab cannot steal it', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    try {
      await hospitalDB.syncQueue.add({
        type: 'UPDATE_DAILY_RECORD',
        payload: { date: '2026-09-03' },
        timestamp: 1,
        retryCount: 0,
        status: 'PENDING',
        opId: 'slow-callable',
        key: 'daily:2026-09-03',
      });

      let finishTransport!: () => void;
      let transportStarted!: () => void;
      const started = new Promise<void>(resolve => {
        transportStarted = resolve;
      });
      const transportedB: string[] = [];
      const workerB = createEngine(async task => {
        transportedB.push(task.opId!);
      });
      const workerA = createEngine(
        () =>
          new Promise<void>(resolve => {
            transportStarted();
            finishTransport = resolve;
          })
      );

      const passA = workerA.processQueue();
      await started;
      // Advance past the initial 30 s lease while workerA is actively running (heartbeats at 10/20/30 s).
      for (let tick = 0; tick < 4; tick += 1) {
        await vi.advanceTimersByTimeAsync(10_000);
        // Let real IndexedDB macrotasks finish renewing the lease before the next tick.
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      await workerB.processQueue();
      expect(transportedB).toEqual([]);

      finishTransport();
      await passA;
      expect(await hospitalDB.syncQueue.count()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
