import { useContext, useMemo } from 'react';
import type { DailyRecordSyncState } from './dailyRecordContextContracts';
import {
  DailyRecordBedsContext,
  DailyRecordBootstrapPhaseContext,
  DailyRecordMetaContext,
  DailyRecordMovementsContext,
  useRequiredDailyValue,
  DailyRecordRecordContext,
  DailyRecordStabilityContext,
  DailyRecordStaffContext,
  DailyRecordSyncContext,
} from '@/context/dailyRecordProviderTree';

export { DailyRecordProvider } from './dailyRecordProviderTree';

export {
  useDailyRecordBedActions,
  useDailyRecordDayActions,
  useDailyRecordPersistenceActions,
  useDailyRecordRecordReader,
  useDailyRecordSyncStateReader,
} from '@/context/useDailyRecordScopedActions';
// Subscribe only to the values the view renders. For events, use the committed readers.
export const useDailyRecordRecord = () =>
  useRequiredDailyValue(DailyRecordRecordContext, 'useDailyRecordRecord');
export const useOptionalDailyRecordRecord = () => useContext(DailyRecordRecordContext);
export const useDailyRecordBeds = () =>
  useRequiredDailyValue(DailyRecordBedsContext, 'useDailyRecordBeds');
export const useOptionalDailyRecordBeds = () => useContext(DailyRecordBedsContext);
export const useDailyRecordMeta = () =>
  useRequiredDailyValue(DailyRecordMetaContext, 'useDailyRecordMeta');
export const useDailyRecordMovements = () =>
  useRequiredDailyValue(DailyRecordMovementsContext, 'useDailyRecordMovements');
export const useDailyRecordStaff = () =>
  useRequiredDailyValue(DailyRecordStaffContext, 'useDailyRecordStaff');
export const useDailyRecordStability = () =>
  useRequiredDailyValue(DailyRecordStabilityContext, 'useDailyRecordStability');
export const useDailyRecordSync = () =>
  useRequiredDailyValue(DailyRecordSyncContext, 'useDailyRecordSync');
export const useDailyRecordBootstrapPhase = () =>
  useRequiredDailyValue(DailyRecordBootstrapPhaseContext, 'useDailyRecordBootstrapPhase');

export const buildDailyRecordStatusModel = ({
  syncStatus,
  lastSyncTime,
  bootstrapPhase,
}: DailyRecordSyncState) => ({
  syncStatus,
  lastSyncTime,
  bootstrapPhase,
  isInitialRemoteHydrationPending: bootstrapPhase === 'remote_record_bootstrapping',
  isSaving: syncStatus === 'saving',
  hasError: syncStatus === 'error',
  isIdle: syncStatus === 'idle',
  isSaved: syncStatus === 'saved',
});

export const useDailyRecordStatus = () => {
  const { syncStatus, lastSyncTime, bootstrapPhase } = useDailyRecordSync();
  return useMemo(
    () => buildDailyRecordStatusModel({ syncStatus, lastSyncTime, bootstrapPhase }),
    [syncStatus, lastSyncTime, bootstrapPhase]
  );
};
