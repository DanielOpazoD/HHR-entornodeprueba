import { useContext } from 'react';
import {
  DayActionsContext,
  PersistenceActionsContext,
  BedActionsContext,
  RecordReadersContext,
  useRequiredDailyValue,
} from './dailyRecordProviderTree';

export const useDailyRecordDayActions = () =>
  useRequiredDailyValue(DayActionsContext, 'useDailyRecordDayActions');
export const useDailyRecordBedActions = () =>
  useRequiredDailyValue(BedActionsContext, 'useDailyRecordBedActions');
export const useOptionalDailyRecordBedActions = () => useContext(BedActionsContext);
export const useDailyRecordPersistenceActions = () =>
  useRequiredDailyValue(PersistenceActionsContext, 'useDailyRecordPersistenceActions');

export const useOptionalDailyRecordPatch = () => useContext(PersistenceActionsContext)?.patchRecord;
export const useDailyRecordSyncStateReader = () => useContext(RecordReadersContext)?.readSyncState;
export const useDailyRecordRecordReader = () => useContext(RecordReadersContext)?.readRecord;
