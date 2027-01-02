import { describe, expect, it, vi } from 'vitest';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { softDeleteDailyRecordRemote } from '@/services/repositories/dailyRecordDeletionService';
import {
  isDailyRecordWriteRejectedResult,
  toDailyRecordWriteError,
  type DailyRecordWriteResult,
} from '@/services/repositories/contracts/dailyRecordResults';

const buildRecord = (date: string): DailyRecord =>
  ({
    date,
    beds: {},
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: `${date}T08:00:00.000Z`,
    nurses: [],
    activeExtraBeds: [],
  }) as DailyRecord;

describe('dailyRecordRepositoryLifecycleSupport', () => {
  it('skips remote deletion when remote access is disabled', async () => {
    const loadRecord = vi.fn();
    const moveToTrash = vi.fn();
    const deleteRemote = vi.fn();

    await softDeleteDailyRecordRemote('2026-02-19', {
      isRemoteEnabled: false,
      loadRecord,
      moveToTrash,
      deleteRemote,
    });

    expect(loadRecord).not.toHaveBeenCalled();
    expect(moveToTrash).not.toHaveBeenCalled();
    expect(deleteRemote).not.toHaveBeenCalled();
  });

  it('moves existing record to trash before remote deletion', async () => {
    const record = buildRecord('2026-02-19');
    const loadRecord = vi.fn().mockResolvedValue(record);
    const moveToTrash = vi.fn().mockResolvedValue(undefined);
    const deleteRemote = vi.fn().mockResolvedValue(undefined);

    await softDeleteDailyRecordRemote('2026-02-19', {
      isRemoteEnabled: true,
      loadRecord,
      moveToTrash,
      deleteRemote,
    });

    expect(moveToTrash).toHaveBeenCalledWith(record);
    expect(deleteRemote).toHaveBeenCalledWith('2026-02-19');
  });
});

const date = '2026-02-19';

describe('dailyRecordResults contracts', () => {
  it.each<[DailyRecordWriteResult, boolean]>([
    [{ date, savedHere: true, state: 'confirmed', localCopy: 'current' }, false],
    [{ date, savedHere: false, state: 'confirmed', localCopy: 'stale' }, true],
    [{ date, savedHere: true, state: 'local', cause: 'retrying' }, false],
    [{ date, savedHere: true, state: 'held', reason: 'field_changed_elsewhere' }, false],
    [{ date, savedHere: true, state: 'held', reason: 'session_changed' }, false],
    [{ date, savedHere: true, state: 'held', reason: 'needs_review' }, true],
    [{ date, savedHere: false, state: 'not_saved', reason: 'blocked' }, true],
  ])('a write that left %o is rejected: %s', (result, rejected) => {
    expect(isDailyRecordWriteRejectedResult(result)).toBe(rejected);
  });

  it('turns a conflict with another writer into a ConcurrencyError, keeping a producer class', () => {
    const conflict: DailyRecordWriteResult = {
      date,
      savedHere: false,
      state: 'not_saved',
      reason: 'local_failed',
      concurrencyConflict: true,
      userSafeMessage: 'El día cambió en otro equipo.',
    };
    const ownClass = Object.assign(new Error('versión'), { name: 'VersionMismatchError' });

    expect(toDailyRecordWriteError(conflict, 'fallback')).toMatchObject({
      name: 'ConcurrencyError',
      message: 'El día cambió en otro equipo.',
    });
    expect(toDailyRecordWriteError({ ...conflict, blockingError: ownClass }, 'fallback')).toBe(
      ownClass
    );
    expect(
      toDailyRecordWriteError({ ...conflict, concurrencyConflict: undefined }, 'fallback').name
    ).toBe('Error');
  });
});
