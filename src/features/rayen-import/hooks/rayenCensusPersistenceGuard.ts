import type { DailyRecord } from '@/types/domain/dailyRecord';

// The audit must be confirmed in its own run. It must never queue behind the next capture.
export const rayenCheckpointOptions = (baseRecord: DailyRecord) =>
  ({
    baseRecord,
    historyPolicy: 'skip',
    requireAtomicCas: true,
    requireConfirmedRecord: true,
    requireRemoteAuthorityFirst: true,
  }) as const;
