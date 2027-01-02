import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { saveBackupImport } from '@/services/repositories/dailyRecordBackupImportWriteService';
import { type DailyRecordWriteResult } from '@/services/repositories/contracts/dailyRecordResults';
import { DataFactory } from '@/tests/factories/DataFactory';

const mocks = vi.hoisted(() => ({ saveDetailed: vi.fn() }));

vi.mock('@/services/repositories/dailyRecordRepositoryWriteService', () => ({
  saveDetailed: mocks.saveDetailed,
}));

/**
 * Online-first backup import saves each day directly via `saveDetailed`, requiring the repository
 * write to be accepted and mirrored locally before counting the day as restored.
 */
const DATE = '2026-11-17';
const day = DataFactory.createMockDailyRecord(DATE, { lastUpdated: '2026-11-17T08:00:00.000Z' });

const confirmedResult = (savedHere: boolean): DailyRecordWriteResult => ({
  date: DATE,
  savedHere,
  state: 'confirmed',
  localCopy: savedHere ? 'current' : 'stale',
});

describe('saveBackupImport', () => {
  beforeEach(async () => {
    mocks.saveDetailed.mockReset();
    await hospitalDB.open();
    await hospitalDB.dailyRecords.clear();
    await hospitalDB.syncQueue.clear();
  });

  it('restores a day confirmed by the server and mirrored locally', async () => {
    mocks.saveDetailed.mockResolvedValue(confirmedResult(true));

    await expect(saveBackupImport([day], [DATE])).resolves.toEqual([]);
    expect(mocks.saveDetailed).toHaveBeenCalledTimes(1);
  });

  it('stops when the server blocks the write', async () => {
    mocks.saveDetailed.mockResolvedValue({
      date: DATE,
      savedHere: false,
      state: 'not_saved',
      reason: 'blocked',
      userSafeMessage: 'Sin conexión con el servidor.',
    } satisfies DailyRecordWriteResult);

    await expect(saveBackupImport([day], [DATE])).rejects.toThrow('Sin conexión con el servidor.');
  });

  it('stops when the write left no local copy', async () => {
    mocks.saveDetailed.mockResolvedValue(confirmedResult(false));

    await expect(saveBackupImport([day], [DATE])).rejects.toMatchObject({
      name: 'BackupImportLocalCopyStaleError',
      committedDates: [DATE],
    });
  });
});
