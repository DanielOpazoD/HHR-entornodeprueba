import { guardAuthoringSession } from '@/services/session/authoringSession';
import type { QueryClient, QueryKey } from '@tanstack/react-query';
import {
  fetchRecordsRangeSorted,
  syncRecordsRange,
} from '@/services/repositories/recordQueryService';
import {
  buildVerifiedReclassificationsStamp,
  filterReclassificationsForRange,
  getCalendarDaysInRange,
  mergeRecordsByDateDesc,
  REMOTE_RANGE_SYNC_INTERVAL_MS,
  type RemoteStatsSnapshot,
} from '@/features/analytics/controllers/minsalStatsVerificationController';
import type {
  MinsalCalculationOptions,
  MinsalStatistics,
  SpecialtyReclassification,
} from '@/types/domain/minsal';
import type { DailyRecordMovementState as DailyRecord } from '@/types/domain/dailyRecordSlices';
import { invokeSantiagoCallable } from '@/services/firebase-runtime/santiagoCallableRouter';
import {
  MOVEMENT_DATE_CORRECTION_WINDOW_DAYS,
  shiftIsoCalendarDate,
} from '@/domain/movements/movementExportDatePolicy';

export const loadMinsalRangeRecords = async (params: {
  previousPeriodStart: string;
  endDate: string;
  lastRemoteRangeSyncByKey: Map<string, number | 'manual'>;
}): Promise<DailyRecord[]> => {
  const { previousPeriodStart, endDate, lastRemoteRangeSyncByKey } = params;
  const { check } = guardAuthoringSession();
  const rangeKey = `${previousPeriodStart}:${endDate}`;
  const lastSyncAt = lastRemoteRangeSyncByKey.get(rangeKey);
  const localRecords = await fetchRecordsRangeSorted(previousPeriodStart, endDate);
  check();
  // A full local calendar says nothing about corrections made on another computer.
  const manual = lastSyncAt === 'manual';
  if (
    !manual &&
    (localRecords.length >= getCalendarDaysInRange(previousPeriodStart, endDate) ||
      (lastSyncAt !== undefined && Date.now() - lastSyncAt < REMOTE_RANGE_SYNC_INTERVAL_MS))
  )
    return localRecords;

  const syncedRecords = await syncRecordsRange(previousPeriodStart, endDate, {
    requireServer: manual,
  });
  check();
  // Only a completed read starts the cooldown. Failed manual reads stay manual on retry.
  if (lastRemoteRangeSyncByKey.get(rangeKey) === lastSyncAt)
    lastRemoteRangeSyncByKey.set(rangeKey, Date.now());
  return syncedRecords.length ? mergeRecordsByDateDesc(localRecords, syncedRecords) : localRecords;
};

export const fetchRemoteMinsalStatsSnapshot = async (params: {
  queryClient: QueryClient;
  reclassificationsQueryKey: QueryKey;
  saveReclassificationMutationKey: QueryKey;
  hospitalId: string;
  startDate: string;
  endDate: string;
  safeRemoteOptions: Pick<MinsalCalculationOptions, 'specialtyGroupingMode'>;
}): Promise<RemoteStatsSnapshot> => {
  const {
    queryClient,
    reclassificationsQueryKey,
    saveReclassificationMutationKey,
    hospitalId,
    startDate,
    endDate,
    safeRemoteOptions,
  } = params;
  const reclassState =
    queryClient.getQueryState<SpecialtyReclassification[]>(reclassificationsQueryKey);
  const isPendingSave =
    queryClient.isMutating({ mutationKey: saveReclassificationMutationKey }) > 0;
  const paddedStart = shiftIsoCalendarDate(startDate, -MOVEMENT_DATE_CORRECTION_WINDOW_DAYS);
  const paddedEnd = shiftIsoCalendarDate(endDate, MOVEMENT_DATE_CORRECTION_WINDOW_DAYS);
  const reclassificationsStamp =
    !isPendingSave &&
    reclassState &&
    reclassState.status === 'success' &&
    !reclassState.error &&
    !reclassState.isInvalidated &&
    reclassState.dataUpdateCount > 0
      ? buildVerifiedReclassificationsStamp(
          reclassState.dataUpdateCount,
          reclassState.dataUpdatedAt,
          filterReclassificationsForRange(reclassState.data ?? [], paddedStart, paddedEnd)
        )
      : null;
  const stats = await invokeSantiagoCallable<
    {
      hospitalId: string;
      startDate: string;
      endDate: string;
      options: Pick<MinsalCalculationOptions, 'specialtyGroupingMode'>;
    },
    MinsalStatistics
  >(
    {
      hospitalId,
      startDate,
      endDate,
      options: safeRemoteOptions,
    },
    {
      name: 'calculateMinsalStatsSantiago',
    }
  );
  return {
    stats,
    reclassificationsStamp,
  };
};
