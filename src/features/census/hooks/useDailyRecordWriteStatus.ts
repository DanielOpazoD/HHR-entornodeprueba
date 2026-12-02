import { useCallback, useSyncExternalStore } from 'react';
import {
  getDailyRecordWriteState,
  subscribeDailyRecordWriteState,
  type DailyRecordWriteKind,
} from '@/services/repositories/dailyRecordWriteCoordinator';

const isSyncCommitKind = (activeKind: DailyRecordWriteKind | null): boolean =>
  activeKind === 'clinical_sync' || activeKind === 'structural_sync';

/** Presentation of this tab's write turns, not proof of remote confirmation. */
export const useDailyRecordWriteStatus = (date: string) => {
  const subscribe = useCallback(
    (listener: () => void) => subscribeDailyRecordWriteState(date, listener),
    [date]
  );
  const getSnapshot = useCallback(() => getDailyRecordWriteState(date), [date]);
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return {
    ...state,
    isSyncCommit: isSyncCommitKind(state.activeKind),
  };
};

/** Primitive selector: avoids re-rendering the census tree on ordinary write turns. */
export const useIsDailyRecordSyncCommit = (date: string): boolean => {
  const subscribe = useCallback(
    (listener: () => void) => subscribeDailyRecordWriteState(date, listener),
    [date]
  );
  const getSnapshot = useCallback(
    () => isSyncCommitKind(getDailyRecordWriteState(date).activeKind),
    [date]
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};
