import { useCallback, useMemo } from 'react';

import { usePersistence } from './usePersistence';

import { useDailyRecordSyncQuery } from './useDailyRecordSyncQuery';

import { useRepositories } from '@/context/RepositoryContext';
import { useNotification } from '@/context/UIContext';
import { useBedManagement } from '@/hooks/useBedManagement';
import { isCensusSyncProtected, SYNC_READ_ONLY_MESSAGE } from '@/hooks/useCensusSyncProtection';
import { useLatestRef } from '@/hooks/useLatestRef';
import { useStabilityRules } from '@/hooks/useStabilityRules';
import type { StaleDayEditGuard } from '@/hooks/useStaleDayEditGuard';
import type { CopyPatientToDateResultLike } from '@/hooks/controllers/dailyRecordCopyPatientAction';
import type { RemoteSyncRuntimeStatus } from '@/services/repositories/repositoryConfig';
import type { DailyRecord } from '@/types/domain/dailyRecord';

import type { DailyRecordContextType } from '@/context/dailyRecordContextContracts';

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

/**
 * Main hook for daily record management.
 * Orchestrates sync, persistence, and domain operations.
 */
export const useDailyRecord = (
  currentDateString: string,
  remoteSyncStatus: RemoteSyncRuntimeStatus = 'local_only',
  ensureStaleDayEditAllowed?: StaleDayEditGuard
): DailyRecordContextType => {
  const { dailyRecord } = useRepositories();
  const { warning } = useNotification();

  const {
    record,
    setRecord,
    syncStatus,
    hasSaveException,
    lastSyncTime,
    bootstrapPhase,
    saveAndUpdate,
    refresh,
    patchRecord,
  } = useDailyRecordSyncQuery(currentDateString, remoteSyncStatus);

  const { createDay, resetDay } = usePersistence({
    currentDateString,
    setRecord,
  });

  const stabilityRules = useStabilityRules(record);
  const bedManagement = useBedManagement(record, patchRecord, ensureStaleDayEditAllowed);

  const copyPatientToDate = useDailyRecordCopyActions({
    record,
    refresh,
    dailyRecord,
    warning,
  });

  return useMemo<DailyRecordContextType>(
    () => ({
      record,
      syncStatus,
      hasSaveException,
      lastSyncTime,
      bootstrapPhase,
      stabilityRules,
      createDay,
      resetDay,
      refresh,
      saveAndUpdate,
      patchRecord,
      ...bedManagement,
      copyPatientToDate,
    }),
    [
      record,
      syncStatus,
      hasSaveException,
      lastSyncTime,
      bootstrapPhase,
      stabilityRules,
      createDay,
      resetDay,
      refresh,
      saveAndUpdate,
      patchRecord,
      bedManagement,
      copyPatientToDate,
    ]
  );
};
