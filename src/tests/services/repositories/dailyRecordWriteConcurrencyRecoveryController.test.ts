import { captureAuthoringSession } from '@/services/session/authoringSession';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveConcurrencyRemoteWriteRecovery } from '@/services/repositories/dailyRecordRemoteWriteController';
import type { DailyRecordWriteResult } from '@/services/repositories/contracts/dailyRecordResults';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import {
  FIELD_CHANGED_ELSEWHERE_MESSAGE,
  createFieldChangedElsewhereError,
} from '@/services/storage/syncErrorCatalog';

vi.mock('@/services/storage/sync', () => ({
  isRetryableSyncError: vi.fn(),
  queueDailyRecordSyncTaskWithLocalRecord: vi.fn(),
}));

import { queueDailyRecordSyncTaskWithLocalRecord } from '@/services/storage/sync';

const buildRecord = (date: string): DailyRecord =>
  ({
    date,
    beds: {},
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '2026-04-15T10:00:00.000Z',
    nurses: [],
    activeExtraBeds: [],
  }) as DailyRecord;

/** A direct send stored here whose remote step met another writer's change. */
const storedHere: DailyRecordWriteResult = {
  date: '2026-04-15',
  savedHere: true,
  state: 'local',
  cause: 'stored',
};

const recover = (error: unknown, changedPaths: string[], allowAutoMerge?: boolean) =>
  resolveConcurrencyRemoteWriteRecovery(
    '2026-04-15',
    buildRecord('2026-04-15'),
    changedPaths,
    error,
    storedHere,
    captureAuthoringSession(),
    allowAutoMerge
  );

describe('dailyRecordWriteConcurrencyRecoveryController', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('holds the edit with its reason when another device changed the same field', async () => {
    const error = createFieldChangedElsewhereError();
    vi.mocked(queueDailyRecordSyncTaskWithLocalRecord).mockResolvedValueOnce({
      accepted: true,
      mode: 'created',
      pendingTasks: 1,
      maxPendingTasks: 1000,
    });

    const step = await recover(error, ['handoffNovedadesNightShift']);

    expect(step).toEqual({
      next: 'return',
      result: expect.objectContaining({
        state: 'held',
        reason: 'field_changed_elsewhere',
        concurrencyConflict: true,
        userSafeMessage: FIELD_CHANGED_ELSEWHERE_MESSAGE,
      }),
    });
    expect(queueDailyRecordSyncTaskWithLocalRecord).toHaveBeenCalledWith(
      expect.objectContaining({ date: '2026-04-15' }),
      expect.objectContaining({
        origin: 'partial_update_retry',
        syncContract: expect.objectContaining({
          changedPaths: ['handoffNovedadesNightShift'],
        }),
      }),
      expect.objectContaining({
        heldByConflict: error,
      })
    );
  });

  it('holds the write for manual review instead of auto-merging on generic concurrency errors', async () => {
    const error = new Error('Concurrency conflict');

    const step = await recover(error, ['beds.R1.patientName']);

    expect(step).toEqual({
      next: 'return',
      result: expect.objectContaining({
        state: 'held',
        reason: 'needs_review',
        concurrencyConflict: true,
        blockingError: error,
        userSafeMessage: 'Se detectó un conflicto remoto que requiere revisión manual.',
      }),
    });
    expect(queueDailyRecordSyncTaskWithLocalRecord).not.toHaveBeenCalled();
  });

  it('fails closed on a stale movement reclassification', async () => {
    const error = new Error('Concurrent reclassification');

    const step = await recover(error, ['discharges', 'cma'], false);

    expect(step).toEqual({
      next: 'return',
      result: expect.objectContaining({
        state: 'held',
        reason: 'needs_review',
        concurrencyConflict: true,
        blockingError: error,
        userSafeMessage:
          'El egreso fue modificado por otro usuario. Recarga el censo antes de reclasificarlo.',
      }),
    });
    expect(queueDailyRecordSyncTaskWithLocalRecord).not.toHaveBeenCalled();
  });
});
