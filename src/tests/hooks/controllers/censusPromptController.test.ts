// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { readPreviousCensus } from '@/features/census/hooks/censusPromptController';
import { DataFactory } from '@/tests/factories/DataFactory';
import { createUnavailableDailyRecordReadResult } from '@/services/repositories/contracts/dailyRecordQueries';
import { createNotFoundDailyRecordReadResult } from '@/services/repositories/dailyRecordReadResultController';

const yesterday = '2026-02-12';
const missing = {
  ...createNotFoundDailyRecordReadResult(yesterday, 'missing'),
  serverConfirmed: true,
};
it.each([
  [missing, 'missing'],
  [{ ...missing, serverConfirmed: false }, 'unavailable'],
  [createUnavailableDailyRecordReadResult(yesterday), 'unavailable'],
  [{ ...missing, record: DataFactory.createMockDailyRecord('2026-02-10') }, 'unavailable'],
  [{ ...missing, record: DataFactory.createMockDailyRecord(yesterday) }, 'available'],
] as const)('requires proof of the adjacent source or its absence (%#)', async (remote, status) => {
  const reader = {
    getLocalForDate: vi.fn().mockResolvedValue(null),
    getForDateWithMeta: vi.fn().mockResolvedValue(remote),
  };
  expect(await readPreviousCensus('2026-02-13', reader)).toEqual(
    status === 'available' ? { status, date: yesterday } : { status }
  );
  expect(reader.getForDateWithMeta).toHaveBeenCalledExactlyOnceWith(yesterday);
});
