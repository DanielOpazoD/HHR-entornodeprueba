import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import type { SaveDailyRecordMutationInput } from './dailyRecordMutationFreshnessController';

export const persistDailyRecordSaveMutation = async (
  dailyRecord: DailyRecordRepositoryPort,
  input: SaveDailyRecordMutationInput
) => {
  const { record, expectedLastUpdated = record.lastUpdated, ...options } = input;
  const result = await dailyRecord.save(record, expectedLastUpdated, options);
  return { record: result.confirmedRecord ?? record, result };
};
