// @vitest-environment node
import { captureAuthoringSession } from '@/services/session/authoringSession';
import { expect, it, vi } from 'vitest';
import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import { DataFactory } from '@/tests/factories/DataFactory';
import { createMockDailyRecordRepositoryPort } from '@/tests/factories/dailyRecordPortMocks';
import { persistDailyRecordSaveMutation } from '@/hooks/controllers/dailyRecordSavePersistenceController';

const record = DataFactory.createMockDailyRecord('2026-08-07', {
  lastUpdated: '2026-08-08T01:00:00.000Z',
});

it.each([false, true])(
  'keeps the original base and carries the save result (structural guard: %s)',
  async structural => {
    const baseRecord = { ...record, lastUpdated: '2026-08-07T23:00:00.000Z' };
    const confirmedRecord = { ...record, lastUpdated: '2026-08-08T01:00:01.000Z' };
    const result = structural
      ? ({
          date: record.date,
          savedHere: true,
          state: 'confirmed',
          localCopy: 'current',
          confirmedRecord,
        } as const)
      : ({ date: record.date, savedHere: true, state: 'local', cause: 'stored' } as const);
    const save = vi.fn<DailyRecordRepositoryPort['save']>().mockResolvedValue(result);
    const repository = createMockDailyRecordRepositoryPort({ save });
    const options = {
      authoringSession: captureAuthoringSession(),
      baseRecord,
      ...(structural ? { requireConfirmedRecord: true, rayenStructuralWriteGuard: true } : {}),
    };

    const receipt = await persistDailyRecordSaveMutation(repository, {
      ...options,
      record,
      expectedLastUpdated: baseRecord.lastUpdated,
    });

    expect(save).toHaveBeenCalledExactlyOnceWith(record, baseRecord.lastUpdated, options);
    expect(receipt).toEqual({ record: structural ? confirmedRecord : record, result });
  }
);
