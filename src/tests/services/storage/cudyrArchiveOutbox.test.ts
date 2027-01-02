// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase/firestore';
import * as firestoreSdk from 'firebase/firestore';
import type { Functions } from 'firebase/functions';
import { defaultFunctionsRuntime } from '@/services/firebase-runtime/functionsRuntime';
import { SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import {
  captureAuthoringSession,
  type AuthoringSession,
} from '@/services/session/authoringSession';
import type { FirestoreServiceRuntimePort } from '@/services/storage/firestore/firestoreServiceRuntime';
import * as indexedDbCore from '@/services/storage/indexeddb/indexedDbCore';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import {
  CUDYR_ARCHIVE_RETENTION_TTL_MS,
  countPendingCudyrArchiveTasks,
  deletePendingCudyrArchiveByKey,
  drainCudyrArchiveOutbox,
  enqueueCudyrArchiveTask,
  markOwnedCudyrArchivesRetained,
  purgeExpiredCudyrArchiveTasks,
  releaseCudyrArchiveHoldByKey,
} from '@/services/storage/sync/cudyrArchiveOutbox';
import type { SyncTask } from '@/services/storage/syncQueueTypes';
import type { CudyrArchiveOutboxPayload } from '@/types/domain/cudyrHistory';

const mockArchiveCallable = vi.hoisted(() => vi.fn());

vi.mock('firebase/functions', () => ({
  httpsCallable: () => mockArchiveCallable,
}));

const OWNER_A = 'user:synthetic-nurse-a';
const OWNER_B = 'user:synthetic-nurse-b';

const mockRuntime: FirestoreServiceRuntimePort = {
  getDb: () => ({}) as Firestore,
  ready: Promise.resolve(),
};

const makePayload = (id: string, authorityDate = '2026-11-10'): CudyrArchiveOutboxPayload => ({
  id,
  request: {
    schemaVersion: 1,
    authorityDate,
    runId: 'run-original-1',
    evaluations: [
      {
        clinicalEpisodeId: `ep-${id}`,
        sourceEvaluationId: `eval-${id}`,
        source: 'gestion_camas',
        recordedAt: `${authorityDate}T22:00:00.000Z`,
        category: 'B2',
      },
    ],
  },
});

const admitOwner = (
  ownerKey: string,
  writerRole: AuthoringSession['writerRole'] = 'nurse_hospital'
) => {
  localStorage.setItem(SESSION_OWNER_KEY, ownerKey);
  setSessionGeneration(ownerKey, ownerKey, writerRole);
  return captureAuthoringSession();
};

describe('cudyrArchiveOutbox', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    await hospitalDB.syncQueue.clear();

    vi.spyOn(defaultFunctionsRuntime, 'getRegionalFunctions').mockResolvedValue(
      {} as unknown as Functions
    );
    vi.mocked(firestoreSdk.getDocFromServer).mockResolvedValue({
      exists: () => true,
      data: () => ({ rayenSync: { runId: 'run-server-rebound' } }),
    } as never);
    mockArchiveCallable.mockImplementation(
      async (request: CudyrArchiveOutboxPayload['request']) => ({
        data: {
          success: true,
          persisted: true,
          captureReceiptId: `receipt-${request.runId}`,
          results: request.evaluations.map(ev => ({
            id: ev.sourceEvaluationId,
            eventKey: `${ev.clinicalEpisodeId}:${ev.sourceEvaluationId}`,
            status: 'recorded',
          })),
        },
      })
    );
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await hospitalDB.syncQueue.clear();
    localStorage.clear();
    sessionStorage.clear();
  });

  describe('enqueueCudyrArchiveTask', () => {
    it('accepts a task for the current owner and sets preOutboxHoldUntil', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-10T23:00:00.000Z') });
      const now = Date.now();
      const session = admitOwner(OWNER_A, 'nurse_hospital');
      const payload = makePayload('cap-1');

      const result = await enqueueCudyrArchiveTask(payload, {
        authoringSession: session,
        holdForMs: 30_000,
      });

      expect(result).toEqual({ accepted: true, key: 'cudyr:cap-1' });
      const rows = await hospitalDB.syncQueue.toArray();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        type: 'ARCHIVE_CUDYR',
        key: 'cudyr:cap-1',
        ownerKey: OWNER_A,
        writerRole: 'nurse_hospital',
        status: 'PENDING',
        retryCount: 0,
        payload,
        timestamp: now,
        nextAttemptAt: now + 30_000,
        preOutboxHoldUntil: now + 30_000,
      });
    });

    it('rejects foreign, missing-owner, or fallback-mode enqueues without writing to syncQueue', async () => {
      admitOwner(OWNER_A);
      const foreignSession: AuthoringSession = {
        ownerKey: OWNER_B,
        generation: OWNER_B,
        writerRole: 'nurse_hospital',
      };
      const missingOwnerSession: AuthoringSession = {
        ownerKey: null,
        generation: null,
      };

      await expect(
        enqueueCudyrArchiveTask(makePayload('cap-foreign'), { authoringSession: foreignSession })
      ).resolves.toEqual({ accepted: false, key: 'cudyr:cap-foreign' });

      await expect(
        enqueueCudyrArchiveTask(makePayload('cap-missing'), {
          authoringSession: missingOwnerSession,
        })
      ).resolves.toEqual({ accepted: false, key: 'cudyr:cap-missing' });

      const currentSession = captureAuthoringSession();
      vi.spyOn(indexedDbCore, 'isDatabaseInFallbackMode').mockReturnValue(true);
      await expect(
        enqueueCudyrArchiveTask(makePayload('cap-fallback'), { authoringSession: currentSession })
      ).resolves.toEqual({ accepted: false, key: 'cudyr:cap-fallback' });

      expect(await hospitalDB.syncQueue.count()).toBe(0);
    });
  });

  describe('deletePendingCudyrArchiveByKey', () => {
    it('removes the pending row on foreground ACK and leaves other owners untouched', async () => {
      const sessionA = admitOwner(OWNER_A);
      await enqueueCudyrArchiveTask(makePayload('shared-id'), { authoringSession: sessionA });

      const sessionB = admitOwner(OWNER_B);
      await enqueueCudyrArchiveTask(makePayload('shared-id'), { authoringSession: sessionB });

      await expect(deletePendingCudyrArchiveByKey('cudyr:shared-id', OWNER_A)).resolves.toBe(true);
      await expect(deletePendingCudyrArchiveByKey('cudyr:shared-id', OWNER_A)).resolves.toBe(false);

      const remaining = await hospitalDB.syncQueue.toArray();
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ ownerKey: OWNER_B, key: 'cudyr:shared-id' });
    });
  });

  describe('releaseCudyrArchiveHoldByKey and drainCudyrArchiveOutbox', () => {
    it('respects preOutboxHoldUntil until released, then replays via transport and deletes on ACK', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-10T23:00:00.000Z') });
      const session = admitOwner(OWNER_A);
      const payload = makePayload('cap-held');

      const { key } = await enqueueCudyrArchiveTask(payload, {
        authoringSession: session,
        holdForMs: 30_000,
      });

      await drainCudyrArchiveOutbox(mockRuntime);
      expect(mockArchiveCallable).not.toHaveBeenCalled();
      expect(await hospitalDB.syncQueue.count()).toBe(1);

      await expect(releaseCudyrArchiveHoldByKey(key, OWNER_A)).resolves.toBe(true);
      const releasedRow = (await hospitalDB.syncQueue.toArray())[0];
      expect(releasedRow.preOutboxHoldUntil).toBeUndefined();
      expect(releasedRow.nextAttemptAt).toBe(0);

      await drainCudyrArchiveOutbox(mockRuntime);

      expect(mockArchiveCallable).toHaveBeenCalledTimes(1);
      expect(mockArchiveCallable).toHaveBeenCalledWith(
        expect.objectContaining({
          authorityDate: '2026-11-10',
          runId: 'run-server-rebound',
          evaluations: payload.request.evaluations,
        })
      );
      expect(await hospitalDB.syncQueue.count()).toBe(0);
    });
  });

  describe('lease expiry recovery', () => {
    it('re-claims and completes a stale PROCESSING row with an expired lease while skipping active leases', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-10T23:05:00.000Z') });
      const now = Date.now();
      admitOwner(OWNER_A);

      await hospitalDB.syncQueue.bulkAdd([
        {
          opId: 'ARCHIVE_CUDYR:cudyr:stale:1',
          type: 'ARCHIVE_CUDYR',
          key: 'cudyr:stale',
          ownerKey: OWNER_A,
          payload: makePayload('stale'),
          timestamp: now - 60_000,
          retryCount: 0,
          status: 'PROCESSING',
          leaseOwner: 'crashed-tab',
          leaseUntil: now - 1_000,
          attemptId: 'stale-attempt',
          processingStartedAt: now - 31_000,
        },
        {
          opId: 'ARCHIVE_CUDYR:cudyr:active:2',
          type: 'ARCHIVE_CUDYR',
          key: 'cudyr:active',
          ownerKey: OWNER_A,
          payload: makePayload('active'),
          timestamp: now - 5_000,
          retryCount: 0,
          status: 'PROCESSING',
          leaseOwner: 'other-live-tab',
          leaseUntil: now + 25_000,
          attemptId: 'active-attempt',
          processingStartedAt: now - 5_000,
        },
      ]);

      await drainCudyrArchiveOutbox(mockRuntime);

      expect(mockArchiveCallable).toHaveBeenCalledTimes(1);
      const remaining = await hospitalDB.syncQueue.toArray();
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({
        key: 'cudyr:active',
        status: 'PROCESSING',
        attemptId: 'active-attempt',
      });
    });
  });

  describe('failure handling', () => {
    it('schedules backoff in PENDING for retryable network errors and clears lease metadata', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-10T23:10:00.000Z') });
      const now = Date.now();
      const session = admitOwner(OWNER_A);
      await enqueueCudyrArchiveTask(makePayload('cap-net'), {
        authoringSession: session,
        holdForMs: 0,
      });

      mockArchiveCallable.mockRejectedValueOnce(
        Object.assign(new Error('Network unavailable'), { code: 'functions/unavailable' })
      );

      await drainCudyrArchiveOutbox(mockRuntime);

      const [row] = await hospitalDB.syncQueue.toArray();
      expect(row).toMatchObject({
        key: 'cudyr:cap-net',
        status: 'PENDING',
        lastErrorCategory: 'network',
      });
      expect(row.nextAttemptAt).toBeGreaterThan(now);
      expect(row.leaseOwner).toBeUndefined();
      expect(row.leaseUntil).toBeUndefined();
      expect(row.attemptId).toBeUndefined();
    });

    it('marks non-retryable authorization errors FAILED immediately', async () => {
      const session = admitOwner(OWNER_A);
      await enqueueCudyrArchiveTask(makePayload('cap-auth'), {
        authoringSession: session,
        holdForMs: 0,
      });

      mockArchiveCallable.mockRejectedValueOnce(
        Object.assign(new Error('Missing permissions'), { code: 'permission-denied' })
      );

      await drainCudyrArchiveOutbox(mockRuntime);

      const [row] = await hospitalDB.syncQueue.toArray();
      expect(row).toMatchObject({
        key: 'cudyr:cap-auth',
        status: 'FAILED',
        retryCount: 1,
        lastErrorCategory: 'authorization',
        lastErrorSeverity: 'high',
      });
    });

    it('marks retryable internal errors FAILED once max retries (5) is exhausted', async () => {
      admitOwner(OWNER_A);
      await hospitalDB.syncQueue.add({
        opId: 'ARCHIVE_CUDYR:cudyr:cap-max:1',
        type: 'ARCHIVE_CUDYR',
        key: 'cudyr:cap-max',
        ownerKey: OWNER_A,
        payload: makePayload('cap-max'),
        timestamp: 1,
        retryCount: 4,
        status: 'PENDING',
        nextAttemptAt: 0,
      });

      mockArchiveCallable.mockRejectedValueOnce(
        Object.assign(new Error('Internal server failure'), { code: 'functions/internal' })
      );

      await drainCudyrArchiveOutbox(mockRuntime);

      const [row] = await hospitalDB.syncQueue.toArray();
      expect(row).toMatchObject({
        key: 'cudyr:cap-max',
        status: 'FAILED',
        retryCount: 5,
      });
    });
  });

  describe('retention and expiry cleanup', () => {
    it('marks owned rows retained, clears active lease/hold and moves PROCESSING back to PENDING', async () => {
      const retainedNow = Date.parse('2026-11-11T00:00:00.000Z');
      const [procId, failedId, retiredId, foreignId] = (await hospitalDB.syncQueue.bulkAdd(
        [
          {
            opId: 'op-proc',
            type: 'ARCHIVE_CUDYR',
            key: 'cudyr:proc',
            ownerKey: OWNER_A,
            payload: makePayload('proc'),
            timestamp: 1,
            retryCount: 0,
            status: 'PROCESSING',
            leaseOwner: 'tab-1',
            leaseUntil: retainedNow + 10_000,
            attemptId: 'att-1',
            processingStartedAt: retainedNow - 1_000,
            preOutboxHoldUntil: retainedNow + 20_000,
          },
          {
            opId: 'op-failed',
            type: 'ARCHIVE_CUDYR',
            key: 'cudyr:failed',
            ownerKey: OWNER_A,
            payload: makePayload('failed'),
            timestamp: 2,
            retryCount: 5,
            status: 'FAILED',
          },
          {
            opId: 'op-retired',
            type: 'ARCHIVE_CUDYR',
            key: 'cudyr:retired',
            ownerKey: OWNER_A,
            payload: makePayload('retired'),
            timestamp: 3,
            retryCount: 0,
            status: 'RETIRED',
          },
          {
            opId: 'op-foreign',
            type: 'ARCHIVE_CUDYR',
            key: 'cudyr:foreign',
            ownerKey: OWNER_B,
            payload: makePayload('foreign'),
            timestamp: 4,
            retryCount: 0,
            status: 'PROCESSING',
            leaseOwner: 'tab-b',
            leaseUntil: retainedNow + 10_000,
          },
        ] satisfies SyncTask[],
        { allKeys: true }
      )) as number[];

      await expect(markOwnedCudyrArchivesRetained(null, retainedNow)).resolves.toBe(0);
      await expect(markOwnedCudyrArchivesRetained(OWNER_A, retainedNow)).resolves.toBe(2);

      const proc = await hospitalDB.syncQueue.get(procId);
      expect(proc).toMatchObject({
        status: 'PENDING',
        nextAttemptAt: 0,
        retainedAt: retainedNow,
      });
      expect(proc?.leaseOwner).toBeUndefined();
      expect(proc?.leaseUntil).toBeUndefined();
      expect(proc?.attemptId).toBeUndefined();
      expect(proc?.processingStartedAt).toBeUndefined();
      expect(proc?.preOutboxHoldUntil).toBeUndefined();

      expect(await hospitalDB.syncQueue.get(failedId)).toMatchObject({
        status: 'FAILED',
        retainedAt: retainedNow,
      });
      expect((await hospitalDB.syncQueue.get(retiredId))?.retainedAt).toBeUndefined();
      expect(await hospitalDB.syncQueue.get(foreignId)).toMatchObject({
        status: 'PROCESSING',
        leaseOwner: 'tab-b',
      });
    });

    it('purges retained rows at or beyond 72h TTL and preserves newer retained and active rows', async () => {
      const now = Date.parse('2026-11-15T00:00:00.000Z');
      await hospitalDB.syncQueue.bulkAdd([
        {
          opId: 'op-expired',
          type: 'ARCHIVE_CUDYR',
          key: 'cudyr:expired',
          ownerKey: OWNER_A,
          payload: makePayload('expired'),
          timestamp: 1,
          retryCount: 0,
          status: 'PENDING',
          retainedAt: now - CUDYR_ARCHIVE_RETENTION_TTL_MS,
        },
        {
          opId: 'op-fresh-retained',
          type: 'ARCHIVE_CUDYR',
          key: 'cudyr:fresh-retained',
          ownerKey: OWNER_A,
          payload: makePayload('fresh-retained'),
          timestamp: 2,
          retryCount: 0,
          status: 'PENDING',
          retainedAt: now - CUDYR_ARCHIVE_RETENTION_TTL_MS + 60_000,
        },
        {
          opId: 'op-active',
          type: 'ARCHIVE_CUDYR',
          key: 'cudyr:active',
          ownerKey: OWNER_B,
          payload: makePayload('active'),
          timestamp: 3,
          retryCount: 0,
          status: 'PENDING',
        },
      ]);

      await expect(purgeExpiredCudyrArchiveTasks(now)).resolves.toBe(1);

      const remainingKeys = (await hospitalDB.syncQueue.toArray()).map(row => row.key).sort();
      expect(remainingKeys).toEqual(['cudyr:active', 'cudyr:fresh-retained']);
    });
  });

  describe('countPendingCudyrArchiveTasks', () => {
    it('counts pending and failed rows scoped by ownerKey and excludes RETIRED rows', async () => {
      await hospitalDB.syncQueue.bulkAdd([
        {
          opId: 'a-pending',
          type: 'ARCHIVE_CUDYR',
          key: 'cudyr:a-1',
          ownerKey: OWNER_A,
          payload: makePayload('a-1'),
          timestamp: 1,
          retryCount: 0,
          status: 'PENDING',
        },
        {
          opId: 'a-processing',
          type: 'ARCHIVE_CUDYR',
          key: 'cudyr:a-2',
          ownerKey: OWNER_A,
          payload: makePayload('a-2'),
          timestamp: 2,
          retryCount: 0,
          status: 'PROCESSING',
        },
        {
          opId: 'a-failed',
          type: 'ARCHIVE_CUDYR',
          key: 'cudyr:a-3',
          ownerKey: OWNER_A,
          payload: makePayload('a-3'),
          timestamp: 3,
          retryCount: 5,
          status: 'FAILED',
        },
        {
          opId: 'a-retired',
          type: 'ARCHIVE_CUDYR',
          key: 'cudyr:a-4',
          ownerKey: OWNER_A,
          payload: makePayload('a-4'),
          timestamp: 4,
          retryCount: 0,
          status: 'RETIRED',
        },
        {
          opId: 'b-pending',
          type: 'ARCHIVE_CUDYR',
          key: 'cudyr:b-1',
          ownerKey: OWNER_B,
          payload: makePayload('b-1'),
          timestamp: 5,
          retryCount: 0,
          status: 'PENDING',
        },
      ]);

      await expect(countPendingCudyrArchiveTasks(OWNER_A)).resolves.toEqual({
        pending: 2,
        failed: 1,
      });
      await expect(countPendingCudyrArchiveTasks(OWNER_B)).resolves.toEqual({
        pending: 1,
        failed: 0,
      });
      await expect(countPendingCudyrArchiveTasks()).resolves.toEqual({
        pending: 3,
        failed: 1,
      });
    });
  });
});
