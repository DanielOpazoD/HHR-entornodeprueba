import { getTodayISO } from '@/utils/dateCoreUtils';
import { isAuthoringSessionCurrent } from '@/services/session/authoringSession';
import {
  mutationOptions,
  onlineManager,
  useQuery,
  useMutation,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import { queryKeys } from '../config/queryClient';
import { useRepositories } from '@/context/RepositoryContext';
import { useEffect, useRef } from 'react';
import {
  createDailyRecordQueryOptions,
  createDailyRecordSubscription,
  getDailyRecordQueryKey,
  invalidateDailyRecordQuery,
  prefetchPreviousDailyRecord,
  setDailyRecordQueryData,
  shouldUseDailyRecordRealtimeSync,
} from '@/hooks/controllers/dailyRecordQueryController';
import { setAcknowledgedDailyRecordQueryData } from '@/hooks/controllers/dailyRecordConfirmedCacheController';
import { isServerConfirmedRead } from '@/hooks/controllers/dailyRecordQueryResultPrecedence';
import {
  getDailyRecordFreshnessStatus,
  markDailyRecordRemoteConfirmed,
  markDailyRecordStaleBaseline,
  markDailyRecordTabHidden,
  markDailyRecordTabVisible,
  subscribeDailyRecordFreshness,
} from '@/hooks/controllers/dailyRecordFreshnessGateController';
import {
  recordCensusRemoteEnabled,
  recordCensusSubscriptionStart,
} from '@/shared/runtime/censusStartupPerf';
import { isDailyRecordWriteRejectedResult } from '@/services/repositories/contracts/dailyRecordResults';
import type { DailyRecordQueryResult } from '@/services/repositories/contracts/dailyRecordQueries';
import {
  getFirestoreSyncState,
  type RemoteSyncRuntimeStatus,
} from '@/services/repositories/repositoryConfig';
import {
  ensureFreshDailyRecordSaveMutation,
  ensureFreshDailyRecordQuery,
  persistDailyRecordSaveMutation,
  type SaveDailyRecordMutationInput,
} from '@/hooks/controllers/dailyRecordMutationFreshnessController';
export { usePatchDailyRecordMutation } from '@/hooks/usePatchDailyRecordMutation';

export const DAILY_RECORD_FRESHNESS_RETRY_DELAYS_MS = [3_000, 10_000, 30_000, 60_000] as const;

/** A check that could not confirm keeps trying by itself, so nobody has to reload to edit again. */
export const useDailyRecordFreshnessRecovery = (
  date: string,
  enabled: boolean,
  dailyRecord: DailyRecordRepositoryPort,
  queryClient: QueryClient
): void => {
  useEffect(() => {
    if (!enabled) return;

    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const schedule = () => {
      clearTimeout(timer);
      timer = undefined;
      const status = getDailyRecordFreshnessStatus(date);
      if (status === 'fresh_remote_confirmed') attempt = 0;
      if (status !== 'blocked_until_remote_check') return;
      const delays = DAILY_RECORD_FRESHNESS_RETRY_DELAYS_MS;
      timer = setTimeout(
        () => {
          if (document.visibilityState !== 'visible' || navigator.onLine === false) {
            schedule();
            return;
          }
          attempt += 1;
          void ensureFreshDailyRecordQuery(date, { dailyRecord, queryClient }, 'resume').catch(
            () => {}
          );
        },
        delays[Math.min(attempt, delays.length - 1)]
      );
    };

    const unsubscribe = subscribeDailyRecordFreshness(schedule);
    schedule();
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [date, enabled, dailyRecord, queryClient]);
};

export const useDailyRecordQuery = (
  date: string,
  isOfflineMode: boolean = false,
  remoteSyncStatus: RemoteSyncRuntimeStatus = 'local_only',
  subscriptionSyncStatus: RemoteSyncRuntimeStatus = remoteSyncStatus
) => {
  const queryClient = useQueryClient();
  const { dailyRecord } = useRepositories();
  const shouldSyncFromRemote = shouldUseDailyRecordRealtimeSync(
    date,
    isOfflineMode,
    remoteSyncStatus
  );
  const shouldSubscribeFromRemote = shouldUseDailyRecordRealtimeSync(
    date,
    isOfflineMode,
    subscriptionSyncStatus
  );
  const previousShouldSyncFromRemoteRef = useRef(shouldSyncFromRemote);
  const prefetchedPreviousForRef = useRef<string | null>(null);

  const query = useQuery<DailyRecordQueryResult>({
    ...createDailyRecordQueryOptions(dailyRecord, date, queryClient, shouldSyncFromRemote),
    enabled: !!date,
    // IndexedDB remains readable when TanStack Query pauses remote requests.
    networkMode: shouldSyncFromRemote ? 'online' : 'always',
    staleTime: query => {
      if (!query.state.data?.record) return 0;
      const configured = queryClient.getDefaultOptions().queries?.staleTime;
      return typeof configured === 'number' || configured === 'static' ? configured : 0;
    },
    refetchOnWindowFocus: true,
    refetchOnReconnect: 'always',
  });

  const { refetch } = query;
  const hasConfirmedRemoteRead =
    query.isFetchedAfterMount && !!query.data?.record && isServerConfirmedRead(query.data);

  useEffect(() => {
    const didRemoteSyncJustBecomeReady =
      !previousShouldSyncFromRemoteRef.current && shouldSyncFromRemote;
    previousShouldSyncFromRemoteRef.current = shouldSyncFromRemote;

    if (!shouldSyncFromRemote) {
      return;
    }

    recordCensusRemoteEnabled(date);

    if (!didRemoteSyncJustBecomeReady) {
      return;
    }

    if (hasConfirmedRemoteRead) {
      return;
    }

    void refetch();
  }, [date, refetch, shouldSyncFromRemote, hasConfirmedRemoteRead]);

  useEffect(() => {
    if (!shouldSubscribeFromRemote) return;

    recordCensusSubscriptionStart(date);
    return createDailyRecordSubscription(dailyRecord, date, queryClient);
  }, [date, queryClient, dailyRecord, shouldSubscribeFromRemote]);

  useDailyRecordFreshnessRecovery(date, shouldSyncFromRemote, dailyRecord, queryClient);

  useEffect(() => {
    if (!shouldSyncFromRemote) return;
    if (typeof document === 'undefined' || typeof window === 'undefined') return;

    const handleResume = () => {
      const resumeState = markDailyRecordTabVisible();
      if (!resumeState.stale) {
        return;
      }

      markDailyRecordStaleBaseline(
        date,
        queryClient.getQueryData<DailyRecordQueryResult>(getDailyRecordQueryKey(date))?.record ??
          null
      );
      void ensureFreshDailyRecordQuery(date, { dailyRecord, queryClient }, 'resume').catch(
        () => {}
      );
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        markDailyRecordTabHidden();
        return;
      }

      if (document.visibilityState === 'visible') {
        handleResume();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleResume);
    window.addEventListener('online', handleResume);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleResume);
      window.removeEventListener('online', handleResume);
    };
  }, [dailyRecord, date, queryClient, shouldSyncFromRemote]);

  useEffect(() => {
    if (!shouldSyncFromRemote) return;
    if (import.meta.env.DEV) return;
    if (!hasConfirmedRemoteRead || prefetchedPreviousForRef.current === date) return;
    if (date !== getTodayISO()) return;
    prefetchedPreviousForRef.current = date;

    prefetchPreviousDailyRecord(queryClient, dailyRecord, date);
  }, [date, queryClient, dailyRecord, shouldSyncFromRemote, hasConfirmedRemoteRead]);

  return {
    ...query,
    data: query.data?.record ?? null,
    runtime: query.data?.runtime ?? null,
  };
};

export const useSaveDailyRecordMutation = () => {
  const queryClient = useQueryClient();
  const { dailyRecord } = useRepositories();

  return useMutation(
    mutationOptions({
      networkMode: 'always',
      mutationFn: (input: SaveDailyRecordMutationInput) =>
        persistDailyRecordSaveMutation(dailyRecord, input),
      onMutate: async (input: SaveDailyRecordMutationInput) => {
        if (!onlineManager.isOnline() && getFirestoreSyncState().reason !== 'manual_override') {
          throw Object.assign(
            new Error('Se requiere conexión con el servidor para confirmar este guardado.'),
            { code: 'unavailable' }
          );
        }
        const newRecord = input.record;
        await ensureFreshDailyRecordSaveMutation(input, { dailyRecord, queryClient });

        await queryClient.cancelQueries({
          queryKey: queryKeys.dailyRecord.byDate(newRecord.date),
        });

        const previousRecord = queryClient.getQueryData<DailyRecordQueryResult>(
          getDailyRecordQueryKey(newRecord.date)
        )?.record;

        if (isAuthoringSessionCurrent(input.authoringSession))
          setDailyRecordQueryData(queryClient, newRecord.date, newRecord);

        return { previousRecord };
      },
      onError: (_err, { record: newRecord, authoringSession }, context) => {
        if (!isAuthoringSessionCurrent(authoringSession)) return;
        if (context?.previousRecord) {
          setDailyRecordQueryData(queryClient, newRecord.date, context.previousRecord);
        }
      },
      onSuccess: async (payload, input, context) => {
        if (!isAuthoringSessionCurrent(input.authoringSession)) return;
        if (isDailyRecordWriteRejectedResult(payload.result)) {
          setDailyRecordQueryData(
            queryClient,
            payload.record.date,
            context?.previousRecord ?? null
          );
          return;
        }
        if (!payload.result || payload.result.state !== 'confirmed') return;
        if (payload.result.confirmedRecord) {
          const published = await setAcknowledgedDailyRecordQueryData(
            queryClient,
            payload.record.date,
            payload.result.confirmedRecord,
            payload.result.confirmedRecord,
            input.record.lastUpdated,
            {
              optimisticRecord: input.record,
              stillCurrent: () => isAuthoringSessionCurrent(input.authoringSession),
            }
          );
          if (!published) return;
        }
        markDailyRecordRemoteConfirmed(payload.record.date, {
          source: 'write',
          remoteLastUpdated: payload.record.lastUpdated,
          confirmedRecord: payload.record,
        });
      },
      onSettled: (payload, _error, input) => {
        if (!isAuthoringSessionCurrent(input.authoringSession)) return;
        if (payload?.result?.state === 'confirmed' && payload.result.confirmedRecord) {
          return;
        }
        if (payload?.record) {
          invalidateDailyRecordQuery(queryClient, payload.record.date);
        }
      },
    })
  );
};
