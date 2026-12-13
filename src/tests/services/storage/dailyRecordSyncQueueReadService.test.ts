import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { readDailyRecordQueueState } from '@/services/storage/sync/dailyRecordSyncQueueReadService';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { SyncTask } from '@/services/storage/syncQueueTypes';

const record = (lastUpdated: string): DailyRecord =>
  ({
    date: '2026-08-17',
    beds: {},
    discharges: [],
    transfers: [],
    cma: [],
    activeExtraBeds: [],
    lastUpdated,
  }) as DailyRecord;

const task = (payload: DailyRecord, status: SyncTask['status']): SyncTask => ({
  opId: `test-${status}-${payload.lastUpdated}`,
  type: 'UPDATE_DAILY_RECORD',
  payload,
  key: `daily:${payload.date}`,
  timestamp: Date.parse('2026-08-17T20:00:00.000Z'),
  retryCount: 0,
  status,
});

describe('dailyRecordSyncQueueReadService', () => {
  beforeEach(async () => {
    await hospitalDB.syncQueue.clear();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await hospitalDB.syncQueue.clear();
  });

  it('recognizes only an active task for the exact local record version', async () => {
    const pending = record('2026-08-17T20:00:00.000Z');
    await hospitalDB.syncQueue.add(task(pending, 'PENDING'));

    const lookup = vi.spyOn(hospitalDB.syncQueue, 'where');
    await expect(readDailyRecordQueueState(pending.date, pending.lastUpdated)).resolves.toEqual({
      writeState: 'active',
      hasPendingWritesForDate: true,
    });
    expect(lookup).toHaveBeenCalledTimes(1);
    await expect(
      readDailyRecordQueueState(pending.date, '2026-08-17T20:00:01.000Z')
    ).resolves.toEqual({ writeState: 'none', hasPendingWritesForDate: true });
  });

  it('keeps the date blocked without a local copy until the released edit is retired', async () => {
    const pending = record('2026-08-17T20:00:00.000Z');
    await expect(readDailyRecordQueueState(pending.date)).resolves.toEqual({
      writeState: 'none',
      hasPendingWritesForDate: false,
    });
    await hospitalDB.syncQueue.add({ ...task(pending, 'CONFLICT'), projectionReleased: true });
    for (const revision of [undefined, pending.lastUpdated]) {
      await expect(readDailyRecordQueueState(pending.date, revision)).resolves.toEqual({
        writeState: 'none',
        hasPendingWritesForDate: true,
      });
    }
  });

  it('detects an active write for the date even when it belongs to another revision', async () => {
    const queued = record('2026-08-17T20:00:00.000Z');
    await hospitalDB.syncQueue.add(task(queued, 'PROCESSING'));

    await expect(
      readDailyRecordQueueState(queued.date, '2026-08-17T20:00:01.000Z')
    ).resolves.toEqual({ writeState: 'none', hasPendingWritesForDate: true });
  });

  it('keeps failed and conflicted exact versions visible to block structural overwrite', async () => {
    const failed = record('2026-08-17T20:00:00.000Z');
    await hospitalDB.syncQueue.add(task(failed, 'FAILED'));

    await expect(readDailyRecordQueueState(failed.date, failed.lastUpdated)).resolves.toEqual({
      writeState: 'failed',
      hasPendingWritesForDate: true,
    });

    await hospitalDB.syncQueue.add(task(failed, 'CONFLICT'));
    await expect(readDailyRecordQueueState(failed.date, failed.lastUpdated)).resolves.toEqual({
      writeState: 'conflict',
      hasPendingWritesForDate: true,
    });
  });

  it.each(['FAILED', 'CONFLICT'] as const)(
    'blocks a date-level checkpoint for an unresolved %s write from another revision',
    async status => {
      const unresolved = record('2026-08-17T20:00:00.000Z');
      await hospitalDB.syncQueue.add(task(unresolved, status));

      await expect(
        readDailyRecordQueueState(unresolved.date, '2026-08-17T20:00:01.000Z')
      ).resolves.toEqual({ writeState: 'none', hasPendingWritesForDate: true });
    }
  );
});
