import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import { admitRemoteDailyRecords } from '@/services/repositories/dailyRecordLocalCachePersistence';
import { prepareDailyRecordForPersistence } from '@/services/repositories/dailyRecordPersistencePreparation';

/** Adopts a server-proven record directly into the local read-only IndexedDB cache. */
export const adoptAuthoritativeRecord = async (
  record: DailyRecord,
  _alreadyAppliedPatch?: DailyRecordPatch,
  options?: { isCurrent?: () => boolean }
): Promise<DailyRecord> => {
  const authoritativeRecord = prepareDailyRecordForPersistence(record, record.date);
  const [admission] = await admitRemoteDailyRecords([
    {
      record: authoritativeRecord,
      remoteRecord: authoritativeRecord,
      serverConfirmed: true,
      skipStoredRead: true,
      ...(options?.isCurrent ? { isCurrent: options.isCurrent } : {}),
    },
  ]);
  if (!admission || !admission.record) throw new Error('No existe una fila admitida.');
  return admission.record;
};
