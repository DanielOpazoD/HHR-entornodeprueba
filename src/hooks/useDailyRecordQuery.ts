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
import { useCallback, useEffect, useRef, useState } from 'react';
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
import type { RemoteSyncRuntimeStatus } from '@/services/repositories/repositoryConfig';
import {
  ensureFreshDailyRecordSaveMutation,
  ensureFreshDailyRecordQuery,
  persistDailyRecordSaveMutation,
  type SaveDailyRecordMutationInput,
} from '@/hooks/controllers/dailyRecordMutationFreshnessController';
import {
  DAILY_RECORD_STORE_CHANGED_EVENT,
  type DailyRecordStoreChangedEventDetail,
} from '@/services/storage/indexeddb/indexedDbRecordEvents';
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
          // A hidden or offline tab gains nothing from reading; returning or reconnecting reads anyway.
          if (document.visibilityState !== 'visible' || navigator.onLine === false) {
            schedule();
            return;
          }
          attempt += 1;
          // The gate records the failure and returns to blocked, which schedules the next attempt.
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

/**
 * The live subscription is gated on the real runtime status, not on the deferred one.
 * Deferring the first remote read smooths initial render; deferring the listener only
 * delays the moment the census can be trusted as server-confirmed.
 */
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
    // Negative cache entries must be revalidated on every visit. Another workstation
    // may have created this census since the previous confirmed absence.
    staleTime: query => {
      if (!query.state.data?.record) return 0;
      const configured = queryClient.getDefaultOptions().queries?.staleTime;
      return typeof configured === 'number' || configured === 'static' ? configured : 0;
    },
    // Brief tab returns can reuse fresh data; stale resumes pass through the freshness gate.
    // A reconnect always re-checks, even fresh data: a short network loss with the page
    // visible never reaches the inactivity gate (its 'online' handler needs a hidden tab).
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

    // The listener now opens before this flip, so it may already have delivered the
    // server document. Skipping the duplicate read only when the server has actually
    // confirmed keeps the remote-hydration guarantee intact in every other case.
    if (hasConfirmedRemoteRead) {
      return;
    }

    void refetch();
  }, [date, refetch, shouldSyncFromRemote, hasConfirmedRemoteRead]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    // A stopped send released after the nurse window gave its fields back to this computer's copy
    // of the day (SAVE-04): the census reads the day again, from the server or that copy.
    const handleStoreChanged = (event: Event) => {
      const detail = (event as CustomEvent<DailyRecordStoreChangedEventDetail>).detail;
      if (detail?.operation === 'release' && detail.dates?.includes(date)) void refetch();
    };
    window.addEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, handleStoreChanged);
    return () => window.removeEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, handleStoreChanged);
  }, [date, refetch]);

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
      // The gate already recorded a failed read and keeps clinical edits blocked until one confirms.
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
    // Keep yesterday available for the ward. Opening history must not fetch another,
    // unselected day, and live updates must not restart the speculative read.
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

  const [remoteSelected, setRemoteSelected] = useState(false);
  const options = mutationOptions({
    mutationFn: (input: SaveDailyRecordMutationInput) =>
      persistDailyRecordSaveMutation(dailyRecord, input),
    onMutate: async (input: SaveDailyRecordMutationInput) => {
      if (input.rayenStructuralWriteGuard && !onlineManager.isOnline()) {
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
        setDailyRecordQueryData(queryClient, payload.record.date, context?.previousRecord ?? null);
        return;
      }
      if (!payload.result || payload.result.state !== 'confirmed') return;
      if (payload.result.confirmedRecord) {
        const published = await setAcknowledgedDailyRecordQueryData(
          queryClient,
          payload.record.date,
          payload.result.localProjectionRecord ?? payload.result.confirmedRecord,
          payload.result.confirmedRecord,
          input.record.lastUpdated,
          {
            retainedProjection: Boolean(payload.result.localProjectionRecord),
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
      // When onSuccess already published the server-confirmed record, skip the redundant refetch.
      if (payload?.result?.state === 'confirmed' && payload.result.confirmedRecord) {
        return;
      }
      if (payload?.record) {
        invalidateDailyRecordQuery(queryClient, payload.record.date);
      }
    },
  });
  // Structural Rayen saves still require the server; ordinary saves must reach IndexedDB offline.
  const local = useMutation({ ...options, networkMode: 'always' });
  const remote = useMutation({ ...options, networkMode: 'online' });
  const { mutate: mutateLocal, mutateAsync: mutateLocalAsync, reset: resetLocal } = local;
  const { mutate: mutateRemote, mutateAsync: mutateRemoteAsync, reset: resetRemote } = remote;
  // Stable identities, so the census actions built on saves do not change on every write step.
  const mutate = useCallback(
    (...args: Parameters<typeof mutateLocal>) => {
      const viaRemote = Boolean(args[0].rayenStructuralWriteGuard);
      setRemoteSelected(viaRemote);
      return viaRemote ? mutateRemote(...args) : mutateLocal(...args);
    },
    [mutateLocal, mutateRemote]
  );
  const mutateAsync = useCallback(
    (...args: Parameters<typeof mutateLocalAsync>) => {
      const viaRemote = Boolean(args[0].rayenStructuralWriteGuard);
      setRemoteSelected(viaRemote);
      return viaRemote ? mutateRemoteAsync(...args) : mutateLocalAsync(...args);
    },
    [mutateLocalAsync, mutateRemoteAsync]
  );
  const reset = useCallback(() => {
    resetLocal();
    resetRemote();
  }, [resetLocal, resetRemote]);
  return {
    ...(remoteSelected ? remote : local),
    isPending: local.isPending || remote.isPending,
    mutate,
    mutateAsync,
    reset,
  };
};
