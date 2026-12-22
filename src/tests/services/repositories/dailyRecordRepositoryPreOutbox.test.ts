import { beforeEach, describe, expect, it, vi } from 'vitest';
import './dailyRecordWriteServiceTestSupport';
import { captureAuthoringSession } from '@/services/session/authoringSession';
import { saveDetailed } from '@/services/repositories/dailyRecordRepositoryWriteService';
import { saveRecordToFirestore } from '@/services/storage/firestore/firestoreRecordWrites';
import { saveRecordStrict as saveToIndexedDB } from '@/services/storage/indexeddb/indexedDbRecordService';
import {
  ackDailyRecordSyncTask,
  queueDailyRecordSyncTaskWithLocalRecord as queueSyncTask,
} from '@/services/storage/sync';
import { buildRecord } from '@/tests/services/repositories/dailyRecordRepositoryWriteServiceFixtures';

describe('dailyRecordRepositoryWriteService pre-outbox', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(queueSyncTask).mockResolvedValue({
      accepted: true,
      mode: 'created',
      pendingTasks: 1,
      maxPendingTasks: 192,
    });
    vi.mocked(ackDailyRecordSyncTask).mockResolvedValue(true);
  });

  it('prequeues full saves with the same sync contract sent to the remote authority write', async () => {
    const record = buildRecord('2026-02-21');
    record.lastUpdated = '2026-02-21T08:00:00.000Z';

    await saveDetailed(record, '2026-02-21T07:55:00.000Z', {
      authoringSession: captureAuthoringSession(),
    });

    expect(queueSyncTask).toHaveBeenCalledWith(
      expect.objectContaining({ date: '2026-02-21' }),
      expect.objectContaining({
        contexts: ['clinical', 'staffing', 'movements', 'handoff', 'metadata'],
        origin: 'direct_queue',
        syncContract: expect.objectContaining({
          expectedVersion: '2026-02-21T07:55:00.000Z',
          changedPaths: ['*'],
          recordRevision: '2026-02-21T08:00:00.000Z',
          mutationId: expect.any(String),
        }),
      }),
      expect.objectContaining({ deferProcessing: true, holdForMs: expect.any(Number) })
    );
    expect(saveRecordToFirestore).toHaveBeenCalledWith(
      expect.objectContaining({ date: '2026-02-21' }),
      '2026-02-21T07:55:00.000Z',
      expect.objectContaining({
        syncContract: expect.objectContaining({
          expectedVersion: '2026-02-21T07:55:00.000Z',
          changedPaths: ['*'],
          recordRevision: '2026-02-21T08:00:00.000Z',
        }),
      })
    );
  });

  it('does not mutate local state or queue a stale structural plan when remote CAS rejects it', async () => {
    const record = buildRecord('2026-02-21');
    record.lastUpdated = '2026-02-21T08:00:00.000Z';
    const conflict = Object.assign(new Error('remote revision changed'), {
      name: 'ConcurrencyError',
    });
    vi.mocked(saveRecordToFirestore).mockRejectedValueOnce(conflict);

    await expect(
      saveDetailed(record, '2026-02-21T07:55:00.000Z', {
        authoringSession: captureAuthoringSession(),
        requireConfirmedRecord: true,
        rayenStructuralWriteGuard: true,
      })
    ).rejects.toBe(conflict);

    expect(saveRecordToFirestore).toHaveBeenCalledOnce();
    expect(queueSyncTask).not.toHaveBeenCalled();
    expect(saveToIndexedDB).not.toHaveBeenCalled();
  });

  it.each([
    [{}, {}],
    [{ writeOrigin: 'backup_restore' as const }, { origin: 'backup_restore' }],
  ])('forwards the save origin to the authority: %j', async (options, expected) => {
    const record = buildRecord('2026-02-21');
    record.lastUpdated = '2026-02-21T08:00:00.000Z';

    await saveDetailed(record, '2026-02-21T07:55:00.000Z', {
      ...options,
      authoringSession: captureAuthoringSession(),
    });

    const writeOptions = vi.mocked(saveRecordToFirestore).mock.calls[0]?.[2];
    expect(writeOptions).toMatchObject(expected);
  });
});
