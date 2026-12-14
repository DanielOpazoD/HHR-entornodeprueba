import { isCensusSyncProtected, SYNC_READ_ONLY_MESSAGE } from '@/hooks/useCensusSyncProtection';
import { useCallback } from 'react';
import { useLatestRef } from '@/hooks/useLatestRef';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { CopyPatientToDateResultLike } from '@/hooks/controllers/dailyRecordCopyPatientAction';

interface UseDailyRecordCopyActionsOptions {
  record: DailyRecord | null;
  refresh: () => void | Promise<void>;
  dailyRecord: {
    copyPatientToDateDetailed: (
      sourceDate: string,
      sourceBedId: string,
      targetDate: string,
      targetBedId: string
    ) => Promise<CopyPatientToDateResultLike>;
  };
  warning: (title: string, message?: string) => void;
}

export const useDailyRecordCopyActions = ({
  record,
  refresh,
  dailyRecord,
  warning,
}: UseDailyRecordCopyActionsOptions) => {
  // Read the day shown at click time, so editing a bed does not rebuild this action.
  const recordRef = useLatestRef(record);
  return useCallback(
    async (bedId: string, targetDate: string, targetBedId?: string) => {
      const currentRecord = recordRef.current;
      if (!currentRecord?.beds[bedId]?.patientName) return;

      const { runCopyPatientToDateAction } =
        await import('@/hooks/controllers/dailyRecordCopyPatientAction');
      if (isCensusSyncProtected()) return warning('Censo en actualización', SYNC_READ_ONLY_MESSAGE);
      await runCopyPatientToDateAction({
        sourceDate: currentRecord.date,
        bedId,
        targetDate,
        targetBedId,
        dailyRecord,
        refresh,
        warning,
      });
    },
    [dailyRecord, recordRef, refresh, warning]
  );
};
