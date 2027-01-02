import { isClinicalEventsOnlyDailyRecordPatch } from '@/services/repositories/dailyRecordClinicalDomainService';
import { mutationOptions, onlineManager, useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { toRecordTimestamp } from '@/services/repositories/contracts/dailyRecordConsistency';
import { queryKeys } from '@/config/queryClient';
import { useRepositories } from '@/context/RepositoryContext';
import { isDailyRecordWriteRejectedResult } from '@/services/repositories/contracts/dailyRecordResults';
import type { DailyRecordQueryResult } from '@/services/repositories/contracts/dailyRecordQueries';
import { resolveDailyRecordWriteIntent } from '@/services/repositories/contracts/dailyRecordWriteIntent';
import { getFirestoreSyncState } from '@/services/repositories/repositoryConfig';
import {
  applyOptimisticDailyRecordPatch,
  getDailyRecordQueryKey,
  setAuthoritativeDailyRecordRead,
  setDailyRecordQueryData,
} from '@/hooks/controllers/dailyRecordQueryController';
import {
  didDailyRecordCacheAdvanceBeyondConfirmation,
  setAcknowledgedDailyRecordQueryData,
} from '@/hooks/controllers/dailyRecordConfirmedCacheController';
import {
  getDailyRecordLastRemoteConfirmedAt,
  markDailyRecordRemoteConfirmed,
} from '@/hooks/controllers/dailyRecordFreshnessGateController';
import { registerPendingDailyRecordPatch } from '@/hooks/controllers/dailyRecordPendingPatchController';
import {
  assertHydratedRemotePatchCanProceed,
  ensureFreshClinicalPatchMutation,
  releasePendingPatchAfterFallbackTtl,
} from '@/hooks/controllers/dailyRecordMutationFreshnessController';
import {
  createDailyRecordPatchBaseRecordRegistry,
  forgetDailyRecordPatchBaseRecord,
  rememberDailyRecordPatchBaseRecord,
} from '@/hooks/controllers/dailyRecordPatchBaseRecordController';
import {
  getDailyRecordPatchMutationKey,
  type DailyRecordPatchMutationVariables,
} from '@/hooks/controllers/dailyRecordPatchMutationController';
import {
  acquireDailyRecordMutationTurn,
  AuthoritativeDailyRecordConflictError,
  capturePatchMutationInput,
  executeDailyRecordPatchWrite,
  isAuthorSessionCurrent,
  type PatchMutationInput,
} from '@/hooks/controllers/dailyRecordPatchMutationExecutor';

export const shouldRollbackOptimisticDailyRecord = (
  cachedRecord: DailyRecord | null | undefined,
  optimisticRecord: DailyRecord | null | undefined
): boolean =>
  !cachedRecord ||
  cachedRecord === optimisticRecord ||
  cachedRecord.lastUpdated === optimisticRecord?.lastUpdated;

export const shouldPublishAuthoritativeConflictRecord = (
  cachedRecord: DailyRecord | null | undefined,
  optimisticRecord: DailyRecord | null | undefined,
  authoritativeRecord: DailyRecord
): boolean =>
  shouldRollbackOptimisticDailyRecord(cachedRecord, optimisticRecord) ||
  toRecordTimestamp(cachedRecord?.lastUpdated) <=
    toRecordTimestamp(authoritativeRecord.lastUpdated);

/** Granular daily-record writes, serialized per date and confirmed online against server authority. */
export const usePatchDailyRecordMutation = (currentDate: string) => {
  const queryClient = useQueryClient();
  const { dailyRecord } = useRepositories();
  const [patchBaseRecords] = useState(createDailyRecordPatchBaseRecordRegistry);
  const options = mutationOptions({
    mutationKey: getDailyRecordPatchMutationKey(currentDate),
    // The repository owns bounded retries; never replay a rejected decision as a new command.
    retry: false,
    networkMode: 'always',
    mutationFn: (input: PatchMutationInput) =>
      executeDailyRecordPatchWrite({
        input,
        currentDate,
        dailyRecord,
        patchBaseRecords,
      }),
    onMutate: async input => {
      const { date = currentDate } = input;
      if (!onlineManager.isOnline() && getFirestoreSyncState().reason !== 'manual_override') {
        throw Object.assign(
          new Error('Se requiere conexión con el servidor para confirmar este cambio.'),
          { code: 'unavailable' }
        );
      }
      const releaseMutationTurn = await acquireDailyRecordMutationTurn(date);
      try {
        const { partial, options } = input;
        const previousRecordBeforeFreshness = queryClient.getQueryData<DailyRecordQueryResult>(
          getDailyRecordQueryKey(date)
        )?.record;
        const remoteConfirmedAtBeforeMutation = getDailyRecordLastRemoteConfirmedAt(date);
        let freshRecord: DailyRecord | null;
        if (resolveDailyRecordWriteIntent(options).startsFromVisibleCensus) {
          freshRecord = previousRecordBeforeFreshness ?? null;
        } else {
          const freshness = await ensureFreshClinicalPatchMutation(date, {
            dailyRecord,
            queryClient,
          });
          assertHydratedRemotePatchCanProceed({
            date,
            attemptedPatch: partial,
            previousRecord: previousRecordBeforeFreshness,
            freshness,
            remoteConfirmedAtBeforeMutation,
          });
          freshRecord = freshness.record;
        }
        rememberDailyRecordPatchBaseRecord(
          patchBaseRecords,
          partial,
          options?.baseRecord ??
            (isClinicalEventsOnlyDailyRecordPatch(partial)
              ? (previousRecordBeforeFreshness ?? freshRecord)
              : freshRecord)
        );

        const skipped = {
          previousRecord: undefined,
          optimisticRecord: undefined,
          unregisterPendingPatch: () => {},
          optimisticApplied: false,
          releaseMutationTurn,
        };
        if (!isAuthorSessionCurrent(input)) return skipped;
        await queryClient.cancelQueries({ queryKey: queryKeys.dailyRecord.byDate(date) });
        if (!isAuthorSessionCurrent(input)) return skipped;
        const isRemoteAuthorityFirst =
          resolveDailyRecordWriteIntent(options).remoteAuthorityFirst ||
          isClinicalEventsOnlyDailyRecordPatch(partial);
        const unregisterPendingPatch = isRemoteAuthorityFirst
          ? () => {}
          : registerPendingDailyRecordPatch(
              date,
              partial,
              options?.baseRecord ?? previousRecordBeforeFreshness ?? freshRecord
            );
        const previousRecord = queryClient.getQueryData<DailyRecordQueryResult>(
          getDailyRecordQueryKey(date)
        )?.record;
        const optimisticApplied = Boolean(
          previousRecord && (!isRemoteAuthorityFirst || options?.optimisticRemoteConfirmed === true)
        );

        let optimisticRecord: DailyRecord | undefined;
        if (previousRecord && optimisticApplied) {
          optimisticRecord = applyOptimisticDailyRecordPatch(previousRecord, partial);
          setDailyRecordQueryData(queryClient, date, optimisticRecord);
        }
        return {
          previousRecord,
          optimisticRecord,
          unregisterPendingPatch,
          optimisticApplied,
          releaseMutationTurn,
        };
      } catch (error) {
        releaseMutationTurn();
        throw error;
      }
    },
    onError: (error, input, context) => {
      const { date = currentDate } = input;
      forgetDailyRecordPatchBaseRecord(patchBaseRecords, input.partial);
      if (!isAuthorSessionCurrent(input)) return;
      if (error instanceof AuthoritativeDailyRecordConflictError) {
        const cachedRecord = queryClient.getQueryData<DailyRecordQueryResult>(
          getDailyRecordQueryKey(date)
        )?.record;
        if (
          shouldPublishAuthoritativeConflictRecord(
            cachedRecord,
            context?.optimisticRecord,
            error.authoritativeRecord
          )
        ) {
          setAuthoritativeDailyRecordRead(queryClient, date, error.authoritativeRecord);
        }
      } else if (context?.optimisticApplied && context.previousRecord) {
        const cachedRecord = queryClient.getQueryData<DailyRecordQueryResult>(
          getDailyRecordQueryKey(date)
        )?.record;
        if (shouldRollbackOptimisticDailyRecord(cachedRecord, context.optimisticRecord)) {
          setDailyRecordQueryData(queryClient, date, context.previousRecord);
        }
      }
    },
    onSuccess: async (payload, input, context) => {
      const { date = currentDate } = input;
      if (!isAuthorSessionCurrent(input)) return;
      if (isDailyRecordWriteRejectedResult(payload.result)) {
        if (context?.optimisticApplied) {
          const cachedRecord = queryClient.getQueryData<DailyRecordQueryResult>(
            getDailyRecordQueryKey(date)
          )?.record;
          if (shouldRollbackOptimisticDailyRecord(cachedRecord, context.optimisticRecord)) {
            setDailyRecordQueryData(queryClient, date, context.previousRecord ?? null);
          }
        }
        return;
      }
      if (payload.result.state !== 'confirmed') return;

      const confirmedRecord = payload.result.confirmedRecord;
      const cachedRecord = queryClient.getQueryData<DailyRecordQueryResult>(
        getDailyRecordQueryKey(date)
      )?.record;
      const cacheAdvancedBeyondConfirmation = didDailyRecordCacheAdvanceBeyondConfirmation(
        cachedRecord,
        confirmedRecord,
        context?.optimisticRecord?.lastUpdated
      );
      const nextDisplayRecord =
        cacheAdvancedBeyondConfirmation && confirmedRecord && cachedRecord
          ? cachedRecord
          : confirmedRecord;
      if (nextDisplayRecord) {
        const published = await setAcknowledgedDailyRecordQueryData(
          queryClient,
          date,
          nextDisplayRecord,
          confirmedRecord,
          context?.optimisticRecord?.lastUpdated,
          { stillCurrent: () => isAuthorSessionCurrent(input) }
        );
        if (!published) return;
      }
      const currentRecord = confirmedRecord ?? cachedRecord;
      if (!currentRecord) return;
      markDailyRecordRemoteConfirmed(date, {
        source: 'write',
        remoteLastUpdated: currentRecord.lastUpdated,
        confirmedRecord: currentRecord,
      });
    },
    onSettled: (payload, error, input, context) => {
      context?.releaseMutationTurn();
      const partial = input.partial;
      if (!context?.unregisterPendingPatch) return;
      if (error || isDailyRecordWriteRejectedResult(payload?.result)) {
        context.unregisterPendingPatch();
        forgetDailyRecordPatchBaseRecord(patchBaseRecords, partial);
        return;
      }
      forgetDailyRecordPatchBaseRecord(patchBaseRecords, partial);
      releasePendingPatchAfterFallbackTtl(context.unregisterPendingPatch);
    },
  });

  const mutation = useMutation(options);
  const { mutate: rawMutate, mutateAsync: rawMutateAsync, reset } = mutation;
  const mutate = useCallback(
    (input: DailyRecordPatchMutationVariables, mutateOptions?: Parameters<typeof rawMutate>[1]) =>
      rawMutate(capturePatchMutationInput(input), mutateOptions),
    [rawMutate]
  );
  const mutateAsync = useCallback(
    (
      input: DailyRecordPatchMutationVariables,
      mutateOptions?: Parameters<typeof rawMutateAsync>[1]
    ) => rawMutateAsync(capturePatchMutationInput(input), mutateOptions),
    [rawMutateAsync]
  );

  return {
    ...mutation,
    mutate,
    mutateAsync,
    reset,
  };
};
