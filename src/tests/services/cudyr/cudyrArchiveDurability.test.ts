// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import type { ArchiveCudyrHistoryRequest } from '@/types/domain/cudyrHistory';
import { admitSyntheticSession, clearSyntheticSession } from '@/tests/utils/syntheticSession';

const h = vi.hoisted(() => {
  // The imported queue registers its initial wakeup before beforeEach can set offline mode.
  Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
  return { archive: vi.fn() };
});
vi.mock('@/services/cudyr/cudyrHistoryService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/cudyr/cudyrHistoryService')>()),
  archiveCudyrHistory: h.archive,
}));
vi.mock('firebase/firestore', async importOriginal => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getDocFromServer: vi.fn().mockResolvedValue({
    exists: () => true,
    data: () => ({ rayenSync: { runId: 'verified-new-run' } }),
  }),
}));
vi.mock('@/services/storage/firestore/firestoreShared', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/storage/firestore/firestoreShared')>()),
  getRecordDocRef: () => ({ id: 'synthetic-doc' }),
}));
import { persistCudyrArchivePart } from '@/features/rayen-import/services/cudyrArchiveQueue';
import {
  countPendingCudyrArchiveTasks,
  CUDYR_ARCHIVE_RETENTION_TTL_MS,
  deletePendingCudyrArchiveByKey,
  drainCudyrArchiveOutbox,
  enqueueCudyrArchiveTask,
  markOwnedCudyrArchivesRetained,
  purgeExpiredCudyrArchiveTasks,
  releaseCudyrArchiveHoldByKey,
} from '@/services/storage/sync/cudyrArchiveOutbox';
import {
  captureAuthoringSession,
  guardAuthoringSession,
} from '@/services/session/authoringSession';

const request: ArchiveCudyrHistoryRequest = {
  schemaVersion: 1,
  authorityDate: '2026-10-06',
  runId: 'source-run',
  evaluations: [
    {
      clinicalEpisodeId: 'episode-test',
      sourceEvaluationId: 'event-test',
      source: 'gestion_camas',
      category: 'C2',
      recordedAt: '2026-10-04T03:00:00-05:00',
      author: 'Autor sintético',
    },
  ],
  capture: {
    id: '00000000-0000-4000-8000-000000000001',
    clinicalEpisodeId: 'episode-test',
    sourceRunId: 'source-run',
    observedAt: '2026-10-06T20:00:00.000Z',
    status: 'observed',
    metadataStatus: 'partial',
    part: 0,
    totalParts: 1,
    totalEvaluations: 1,
  },
};
beforeEach(async () => {
  await hospitalDB.syncQueue.clear();
  vi.clearAllMocks();
  admitSyntheticSession('user:synthetic', 'session-test');
  Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
});
afterEach(() => {
  clearSyntheticSession();
});
describe('CUDYR archive real IndexedDB outbox', () => {
  it('holds a newly enqueued capture until released, and deletes it on foreground acknowledgement', async () => {
    const session = captureAuthoringSession();
    const queued = await enqueueCudyrArchiveTask(
      { id: '00000000-0000-4000-8000-000000000001', request },
      { authoringSession: session, holdForMs: 30_000 }
    );
    expect(queued).toEqual({
      accepted: true,
      key: 'cudyr:00000000-0000-4000-8000-000000000001',
    });

    // While held, an online drain must not claim or double-send the foreground capture.
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    await drainCudyrArchiveOutbox();
    expect(h.archive).not.toHaveBeenCalled();
    expect(await hospitalDB.syncQueue.count()).toBe(1);

    // Foreground acknowledgement deletes the pending capture cleanly by owner + key.
    expect(await deletePendingCudyrArchiveByKey(queued.key, 'user:other')).toBe(false);
    expect(await deletePendingCudyrArchiveByKey(queued.key, 'user:synthetic')).toBe(true);
    expect(await hospitalDB.syncQueue.count()).toBe(0);
  });

  it('preserves owner captures across logout for 72h and reports accurate pending/failed counts', async () => {
    const session = captureAuthoringSession();
    const queued = await enqueueCudyrArchiveTask(
      { id: '00000000-0000-4000-8000-000000000002', request },
      { authoringSession: session, holdForMs: 30_000 }
    );
    expect(queued.accepted).toBe(true);
    expect(await releaseCudyrArchiveHoldByKey(queued.key, 'user:synthetic')).toBe(true);
    expect(await countPendingCudyrArchiveTasks('user:synthetic')).toEqual({
      pending: 1,
      failed: 0,
    });

    const logoutAt = Date.parse('2026-10-06T21:00:00.000Z');
    expect(await markOwnedCudyrArchivesRetained('user:synthetic', logoutAt)).toBe(1);
    expect(await purgeExpiredCudyrArchiveTasks(logoutAt + CUDYR_ARCHIVE_RETENTION_TTL_MS - 1)).toBe(
      0
    );
    expect(await hospitalDB.syncQueue.count()).toBe(1);

    expect(await purgeExpiredCudyrArchiveTasks(logoutAt + CUDYR_ARCHIVE_RETENTION_TTL_MS)).toBe(1);
    expect(await hospitalDB.syncQueue.count()).toBe(0);
    expect(await countPendingCudyrArchiveTasks('user:synthetic')).toEqual({
      pending: 0,
      failed: 0,
    });
  });

  it('survives a database reopen and replays the exact captured history after the connection returns', async () => {
    h.archive.mockRejectedValueOnce(new Error('offline'));
    expect(await persistCudyrArchivePart(request, undefined, guardAuthoringSession())).toBe(
      'queued'
    );
    hospitalDB.close();
    await hospitalDB.open();
    const pending = await hospitalDB.syncQueue.toArray();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      type: 'ARCHIVE_CUDYR',
      ownerKey: 'user:synthetic',
      payload: { request },
    });
    h.archive.mockResolvedValue({
      success: true,
      persisted: true,
      captureReceiptId: 'receipt-test',
      results: [{ id: 'observation', eventKey: 'event', status: 'recorded' }],
    });
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    await drainCudyrArchiveOutbox();
    await vi.waitFor(async () => {
      expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
    });
    expect(h.archive).toHaveBeenLastCalledWith(
      { ...request, runId: 'verified-new-run' },
      expect.objectContaining({ check: expect.any(Function) })
    );
  });
});
