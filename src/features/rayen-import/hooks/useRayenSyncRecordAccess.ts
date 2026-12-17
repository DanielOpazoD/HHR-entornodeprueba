import { useMemo } from 'react';
import type { useRepositories } from '@/context/RepositoryContext';

type DailyRecordRepository = ReturnType<typeof useRepositories>['dailyRecord'];

export const readConfirmedCensus = async (dailyRecord: DailyRecordRepository, date: string) => {
  const record = await dailyRecord.getAuthoritativeForDate(date);
  if (!record)
    throw new Error('La versión confirmada del censo todavía no se leyó. Vuelve a intentar.');
  return record;
};

export const useRayenSyncRecordAccess = (dailyRecord: DailyRecordRepository) =>
  useMemo(
    () => ({
      loadFreshClinicalRecord: async (date: string) => {
        const result = await dailyRecord.getForDateWithMeta(date, true);
        if (!result.record)
          throw new Error('La versión vigente del censo todavía no se leyó. Vuelve a intentar.');
        return result.record;
      },
      loadAuthoritativeStructuralRecord: (date: string) => readConfirmedCensus(dailyRecord, date),
      loadLocalStructuralRecord: (date: string) => dailyRecord.getLocalForDateWithMeta(date),
      loadCudyrIdentityContext: (date: string) => dailyRecord.getAuthoritativeForDate(date),
    }),
    [dailyRecord]
  );
