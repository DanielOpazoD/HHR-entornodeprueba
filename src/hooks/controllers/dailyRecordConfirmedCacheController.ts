import { replaceEqualDeep, type QueryClient } from '@tanstack/react-query';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type {
  DailyRecordQueryResult,
  DailyRecordQueryRuntime,
} from '@/services/repositories/contracts/dailyRecordQueries';
import { createDailyRecordQueryResult } from '@/services/repositories/contracts/dailyRecordQueries';
import { toRecordTimestamp } from '@/services/repositories/contracts/dailyRecordConsistency';
import { hasSameComparableValue } from '@/services/repositories/conflictResolutionUtils';
import {
  getDailyRecordQueryKey,
  setDailyRecordQueryData,
} from '@/hooks/controllers/dailyRecordQueryController';
import {
  applyPendingExplicitCensusPatch,
  releaseConfirmedPendingDailyRecordPatches,
} from '@/hooks/controllers/dailyRecordPendingPatchController';

const createProjectionRuntime = (date: string, remote: boolean): DailyRecordQueryRuntime => ({
  date,
  serverConfirmed: true,
  availabilityState: 'resolved',
  consistencyState: remote ? 'remote_authoritative' : 'local_only',
  sourceOfTruth: remote ? 'remote' : 'local',
  retryability: 'not_applicable',
  recoveryAction: 'none',
  conflictSummary: null,
  observabilityTags: ['daily_record', 'write', remote ? 'remote_confirmed' : 'local_projection'],
  repairApplied: false,
});

export const didDailyRecordCacheAdvanceBeyondConfirmation = (
  cachedRecord: DailyRecord | null | undefined,
  confirmedRecord: DailyRecord | null | undefined,
  optimisticLastUpdated?: string
) =>
  Boolean(
    cachedRecord &&
    confirmedRecord &&
    cachedRecord.lastUpdated !== optimisticLastUpdated &&
    toRecordTimestamp(cachedRecord.lastUpdated) > toRecordTimestamp(confirmedRecord.lastUpdated)
  );

export const setAcknowledgedDailyRecordQueryData = async (
  queryClient: QueryClient,
  date: string,
  displayRecord: DailyRecord,
  confirmedRecord?: DailyRecord,
  optimisticLastUpdated?: string,
  {
    retainedProjection,
    optimisticRecord,
    stillCurrent,
  }: {
    retainedProjection?: boolean;
    optimisticRecord?: DailyRecord;
    /** Asked again after the wait below: the session may end while queries are cancelled. */
    stillCurrent?: () => boolean;
  } = {}
): Promise<boolean> => {
  if (!confirmedRecord) {
    setDailyRecordQueryData(queryClient, date, displayRecord);
    return true;
  }
  const isConfirmedProjection =
    !retainedProjection && hasSameComparableValue(displayRecord, confirmedRecord);
  const incomingRecord = isConfirmedProjection ? confirmedRecord : displayRecord;
  const queryKey = getDailyRecordQueryKey(date);
  await queryClient.cancelQueries({ queryKey, exact: true });
  if (stillCurrent && !stillCurrent()) return false;
  queryClient.setQueryData<DailyRecordQueryResult>(queryKey, previous => {
    const cachedRecord = previous?.record;
    releaseConfirmedPendingDailyRecordPatches(date, confirmedRecord, cachedRecord ?? undefined);
    const retainCached = Boolean(
      cachedRecord &&
      (isConfirmedProjection ||
        (!hasSameComparableValue(cachedRecord, displayRecord) &&
          (!retainedProjection || !hasSameComparableValue(cachedRecord, confirmedRecord)))) &&
      ((optimisticRecord &&
        !hasSameComparableValue(cachedRecord, optimisticRecord) &&
        !hasSameComparableValue(cachedRecord, confirmedRecord)) ||
        didDailyRecordCacheAdvanceBeyondConfirmation(
          cachedRecord,
          incomingRecord,
          optimisticLastUpdated
        ))
    );
    const record = applyPendingExplicitCensusPatch(
      date,
      retainCached && cachedRecord ? cachedRecord : incomingRecord,
      cachedRecord ?? undefined
    );
    const nextResult =
      previous &&
      (retainCached ||
        (!isConfirmedProjection &&
          !retainedProjection &&
          cachedRecord?.lastUpdated === displayRecord.lastUpdated))
        ? { ...previous, record, runtime: { ...previous.runtime, serverConfirmed: true } }
        : createDailyRecordQueryResult(
            record,
            createProjectionRuntime(date, isConfirmedProjection)
          );
    return replaceEqualDeep(previous, nextResult);
  });
  return true;
};

/** Publishes an authority-confirmed payload without letting an older write ACK replace newer remote data. */
export const setRemoteConfirmedDailyRecordQueryData = (
  queryClient: QueryClient,
  date: string,
  confirmedRecord: DailyRecord,
  options: {
    replaceOptimisticLastUpdated?: string;
    optimisticRecord?: DailyRecord;
    stillCurrent?: () => boolean;
  } = {}
) =>
  setAcknowledgedDailyRecordQueryData(
    queryClient,
    date,
    confirmedRecord,
    confirmedRecord,
    options.replaceOptimisticLastUpdated,
    { optimisticRecord: options.optimisticRecord, stillCurrent: options.stillCurrent }
  );
