import { useMemo } from 'react';

import { usePersistence } from './usePersistence';

import { useDailyRecordSyncQuery } from './useDailyRecordSyncQuery';

import { useRepositories } from '@/context/RepositoryContext';
import { useNotification } from '@/context/UIContext';
import { useBedManagement } from '@/hooks/useBedManagement';
import { useStabilityRules } from '@/hooks/useStabilityRules';
import type { StaleDayEditGuard } from '@/hooks/useStaleDayEditGuard';
import { useDailyRecordCopyActions } from '@/hooks/useDailyRecordCopyActions';
import type { RemoteSyncRuntimeStatus } from '@/services/repositories/repositoryConfig';

import type { DailyRecordContextType } from '@/context/dailyRecordContextContracts';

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
