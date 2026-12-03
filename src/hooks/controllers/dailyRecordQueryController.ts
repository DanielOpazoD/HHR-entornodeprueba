import { addCalendarDays } from '@/utils/clinicalDateUtils';
import type { QueryClient, QueryFunctionContext } from '@tanstack/react-query';
import { queryKeys } from '@/config/queryClient';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import { hasSamePatientEpisodeIdentity } from '@/domain/clinical-episode/patientEpisodeIdentityPolicy';
import { applyPatches } from '@/utils/patchUtils';
import { applyPendingExplicitCensusPatch } from '@/hooks/controllers/dailyRecordPendingPatchController';
import {
  createDailyRecordQueryResult,
  createGetDailyRecordQuery,
  type DailyRecordQueryResult,
  type DailyRecordQueryRuntime,
  type DailyRecordReadResult,
} from '@/services/repositories/contracts/dailyRecordQueries';
import {
  getFirestoreSyncState,
  type FirestoreSyncState,
  type RemoteSyncRuntimeStatus,
} from '@/services/repositories/repositoryConfig';
import { dailyRecordObservability } from '@/services/repositories/dailyRecordOperationalTelemetry';
import { markDailyRecordRemoteConfirmed } from '@/hooks/controllers/dailyRecordFreshnessGateController';
import { didDailyRecordFreshnessHydrateNewerRemote } from '@/hooks/controllers/dailyRecordFreshnessHydrationController';
import {
  isServerConfirmedRead,
  reconcileDailyRecordQueryResult,
  settleFinishedPointRead,
} from '@/hooks/controllers/dailyRecordQueryResultPrecedence';
import {
  createPointReadPublication,
  publishDailyRecordQueryData,
  retainedPointReadPublication,
} from '@/hooks/controllers/dailyRecordPointReadPublication';
import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import { sessionEpochGuard } from '@/services/session/sessionStorageTransition';

type DailyRecordReader = Pick<DailyRecordRepositoryPort, 'getForDateWithMeta'>;
type DailyRecordSubscriber = Pick<
  DailyRecordRepositoryPort,
  'getForDateWithMeta' | 'subscribeDetailed'
>;

export const getDailyRecordQueryKey = (date: string) => queryKeys.dailyRecord.byDate(date);

const createDefaultRuntime = (
  date: string,
  record: DailyRecord | null
): DailyRecordQueryRuntime => ({
  date,
  serverConfirmed: false,
  availabilityState: record ? 'resolved' : 'unconfirmed_missing',
  consistencyState: record ? 'local_only' : 'missing',
  sourceOfTruth: record ? 'local' : 'none',
  retryability: 'not_applicable',
  recoveryAction: 'none',
  conflictSummary: null,
  observabilityTags: ['daily_record', 'read'],
  repairApplied: false,
});

const createQueryResultFromRecord = (
  date: string,
  record: DailyRecord | null,
  runtime: DailyRecordQueryRuntime = createDefaultRuntime(date, record)
): DailyRecordQueryResult => createDailyRecordQueryResult(record, runtime);

const createRuntimeFromResult = (
  date: string,
  result: DailyRecordReadResult
): DailyRecordQueryRuntime => {
  const {
    consistencyState,
    record,
    sourceOfTruth,
    retryability,
    serverConfirmed,
    conflictSummary,
  } = result;
  const recoverable = retryability !== 'not_applicable' || sourceOfTruth === 'local';
  const unavailable = consistencyState === 'unavailable';
  const missing = conflictSummary?.kind === 'remote_missing';
  return {
    date,
    serverConfirmed,
    availabilityState: record
      ? recoverable
        ? 'recoverable_local'
        : 'resolved'
      : unavailable
        ? 'temporarily_unavailable'
        : serverConfirmed && missing
          ? 'confirmed_missing'
          : 'unconfirmed_missing',
    consistencyState,
    sourceOfTruth,
    retryability,
    recoveryAction: result.recoveryAction,
    conflictSummary,
    observabilityTags: result.observabilityTags,
    userSafeMessage: result.userSafeMessage,
    repairApplied: result.repairApplied,
  };
};

const confirmAcceptedDailyRecordRead = (
  date: string,
  accepted: DailyRecordQueryResult,
  previousRecord: DailyRecord | null | undefined,
  source: 'query' | 'subscription'
) => {
  const { record, runtime } = accepted;
  if (!record || !isServerConfirmedRead(accepted)) return;
  markDailyRecordRemoteConfirmed(date, {
    source,
    ...(runtime.sourceOfTruth === 'remote'
      ? {
          remoteLastUpdated: record.lastUpdated,
          remoteHydratedNewerRecord: didDailyRecordFreshnessHydrateNewerRemote({ record, runtime }),
          previousRecord,
          confirmedRecord: record,
        }
      : {}),
  });
};

export const createDailyRecordQueryOptions = (
  dailyRecord: DailyRecordReader,
  date: string,
  queryClient: QueryClient,
  syncFromRemote: boolean = true
) => {
  return {
    queryKey: getDailyRecordQueryKey(date),
    structuralSharing: publishDailyRecordQueryData,
    queryFn: async (context?: Pick<QueryFunctionContext, 'signal'>) => {
      const signal = context?.signal;
      const key = getDailyRecordQueryKey(date);
      const startedWith = queryClient.getQueryData<DailyRecordQueryResult>(key);
      const query = createGetDailyRecordQuery(date, syncFromRemote);
      const read = await dailyRecord.getForDateWithMeta(query.date, query.syncFromRemote);
      const incoming = createDailyRecordQueryResult(
        read.record,
        createRuntimeFromResult(date, read)
      );
      signal?.throwIfAborted();
      const current = queryClient.getQueryData<DailyRecordQueryResult>(key);
      const { result, confirms } = settleFinishedPointRead({
        startedWith,
        current,
        incoming,
        superseded: read.publication === 'superseded',
      });
      return createPointReadPublication(
        result,
        current,
        () => queryClient.getQueryData<DailyRecordQueryResult>(key),
        accepted => confirmAcceptedDailyRecordRead(date, accepted, current?.record, 'query'),
        confirms,
        result.record === read.record ? (current?.record ?? null) : null
      );
    },
  };
};

export const shouldUseDailyRecordRealtimeSync = (
  date: string,
  isOfflineMode: boolean,
  remoteSyncStatus: RemoteSyncRuntimeStatus,
  firestoreSyncState: FirestoreSyncState = getFirestoreSyncState()
) =>
  Boolean(date) &&
  !isOfflineMode &&
  remoteSyncStatus === 'ready' &&
  firestoreSyncState.mode === 'enabled';

export const createDailyRecordSubscription = (
  dailyRecord: DailyRecordSubscriber,
  date: string,
  queryClient: QueryClient
) => {
  let isSubscriptionActive = true;
  let realtimeRevision = 0;
  const queryKey = getDailyRecordQueryKey(date);
  const isSessionCurrent = sessionEpochGuard();

  const applyResolvedQueryResult = (result: DailyRecordQueryResult) =>
    queryClient.setQueryData(queryKey, result);

  // A read goes on screen through the point read's own publication: the same pending-edit
  // overlay, release of edits the server holds, and confirmation, whichever channel brought it.
  const publishResolvedRecord = (
    result: DailyRecordQueryResult,
    previousResult: DailyRecordQueryResult | undefined,
    confirms: boolean,
    confirm: (accepted: DailyRecordQueryResult) => void = () => {}
  ) => {
    const publication = createPointReadPublication(
      result,
      previousResult,
      () => queryClient.getQueryData<DailyRecordQueryResult>(queryKey),
      confirm,
      confirms,
      previousResult?.record ?? null
    );
    queryClient.setQueryData<DailyRecordQueryResult>(
      queryKey,
      current => publishDailyRecordQueryData(current, publication) as DailyRecordQueryResult
    );
  };

  const reconcileNullRealtimeRecord = (
    previousResult: DailyRecordQueryResult,
    canReusePointRead: boolean
  ) => {
    const recoveryRevision = realtimeRevision;
    const recoveryQuery = queryClient
      .getQueryCache()
      .find<DailyRecordQueryResult>({ queryKey, exact: true });
    const recoveryState = recoveryQuery?.state;
    const isCurrentRecovery = () =>
      isSubscriptionActive &&
      isSessionCurrent() &&
      recoveryRevision === realtimeRevision &&
      queryClient.getQueryCache().find({ queryKey, exact: true }) === recoveryQuery;
    const inFlightRead =
      canReusePointRead && recoveryState?.fetchStatus === 'fetching'
        ? recoveryQuery?.promise
        : undefined;
    if (inFlightRead) {
      // Reconnect and the freshness gate already use this query. Only recover separately
      // if that read finishes without confirming the day.
      const recoverIfUnconfirmed = (read?: DailyRecordQueryResult) => {
        if (!isCurrentRecovery()) return;
        if (read && isServerConfirmedRead(read) && !retainedPointReadPublication(read)) return;
        const current = queryClient.getQueryData<DailyRecordQueryResult>(queryKey);
        if (current?.record) reconcileNullRealtimeRecord(current, false);
      };
      void inFlightRead.then(recoverIfUnconfirmed, () => recoverIfUnconfirmed());
      return;
    }

    const ownsRecovery = () => isCurrentRecovery() && recoveryQuery?.state === recoveryState;
    const read = dailyRecord.getForDateWithMeta(date);

    void read
      .then(reconciledResult => {
        if (!ownsRecovery()) {
          return;
        }
        const recovered = createDailyRecordQueryResult(
          reconciledResult.record,
          createRuntimeFromResult(reconciledResult.date, reconciledResult)
        );
        const resolved = reconcileDailyRecordQueryResult(previousResult, recovered);
        if (recovered.record) {
          dailyRecordObservability.recordEvent('recovered_null_realtime_record', 'degraded', {
            date,
            runtimeState: 'recoverable',
            issues: [
              'Se evitó un vaciado transitorio del registro después de una suscripción realtime nula.',
            ],
            context: {
              previousLastUpdated: previousResult.record?.lastUpdated,
              recoveredLastUpdated: recovered.record.lastUpdated,
              retainedPreviousRecord: resolved.record === previousResult.record,
              consistencyState: recovered.runtime.consistencyState,
              availabilityState: recovered.runtime.availabilityState,
            },
          });
          if (resolved === previousResult) return;
          if (resolved.record === previousResult.record) {
            // Retaining cached data is not an acknowledgement of pending edits.
            applyResolvedQueryResult(resolved);
          } else {
            // As before, the recovery never confirms freshness; it releases pending edits only
            // when the recovered read itself is published.
            publishResolvedRecord(resolved, previousResult, resolved === recovered);
          }
          return;
        }

        const confirmedMissing = recovered.runtime.availabilityState === 'confirmed_missing';
        dailyRecordObservability.recordEvent(
          confirmedMissing ? 'confirmed_null_realtime_record' : 'unavailable_null_realtime_record',
          'degraded',
          {
            date,
            runtimeState: confirmedMissing ? 'retryable' : 'blocked',
            issues: [
              confirmedMissing
                ? 'El repositorio confirmó la ausencia del registro después de una suscripción realtime nula.'
                : 'No se pudo confirmar la existencia del registro después de una suscripción realtime nula.',
            ],
            context: {
              previousLastUpdated: previousResult.record?.lastUpdated,
              consistencyState: recovered.runtime.consistencyState,
              availabilityState: recovered.runtime.availabilityState,
            },
          }
        );
        applyResolvedQueryResult(resolved);
      })
      .catch(error => {
        if (!ownsRecovery()) {
          return;
        }
        dailyRecordObservability.recordError(
          'reconcile_null_realtime_record',
          error,
          {
            code: 'daily_record_realtime_null_reconciliation_failed',
            message: 'No fue posible reconciliar un registro nulo emitido por realtime.',
            severity: 'warning',
            userSafeMessage: 'Se mantuvo la copia local mientras se revalida el registro del día.',
          },
          {
            date,
            context: {
              previousLastUpdated: previousResult.record?.lastUpdated,
            },
          }
        );
        applyResolvedQueryResult({
          ...previousResult,
          runtime: { ...previousResult.runtime, serverConfirmed: false },
        });
      });
  };

  const handleResolvedRealtimeResult = (result: DailyRecordQueryResult) => {
    if (!isSubscriptionActive) {
      return;
    }

    realtimeRevision += 1;
    const previousResult = queryClient.getQueryData<DailyRecordQueryResult>(queryKey);
    if (result.record) {
      const reconciled = reconcileDailyRecordQueryResult(previousResult, result);
      if (reconciled === previousResult) {
        return;
      }
      publishResolvedRecord(reconciled, previousResult, true, accepted =>
        confirmAcceptedDailyRecordRead(date, accepted, previousResult?.record, 'subscription')
      );
      return;
    }

    if (!previousResult?.record) {
      // Firestore answers a known target from its cache before the server. A cached miss says
      // nothing about this date: the point read and the server snapshot decide, and the day keeps
      // loading instead of showing a failed check. Listener failures arrive through onFailure.
      if (result.runtime.serverConfirmed) applyResolvedQueryResult(result);
      return;
    }

    reconcileNullRealtimeRecord(previousResult, !result.runtime.serverConfirmed);
  };

  const stop = dailyRecord.subscribeDetailed(
    date,
    result => {
      handleResolvedRealtimeResult(
        createDailyRecordQueryResult(result.record, createRuntimeFromResult(date, result))
      );
    },
    result => {
      if (!isSubscriptionActive) return;
      realtimeRevision += 1;
      applyResolvedQueryResult(
        reconcileDailyRecordQueryResult(
          queryClient.getQueryData<DailyRecordQueryResult>(queryKey),
          createDailyRecordQueryResult(null, createRuntimeFromResult(date, result))
        )
      );
    }
  );
  return () => {
    isSubscriptionActive = false;
    stop();
  };
};

export const prefetchPreviousDailyRecord = (
  queryClient: QueryClient,
  dailyRecord: DailyRecordReader,
  date: string
) =>
  queryClient.prefetchQuery({
    ...createDailyRecordQueryOptions(dailyRecord, addCalendarDays(date, -1), queryClient),
    staleTime: 5 * 60 * 1000,
  });

/**
 * Warms a hovered/focused day into React Query purely from local IndexedDB
 * (`syncFromRemote: false` — zero Firestore reads) so clicking that day paints
 * immediately without waiting for Dexie before live confirmation arrives.
 */
export const prefetchLocalDailyRecord = (
  queryClient: QueryClient,
  dailyRecord: DailyRecordReader,
  date: string
) => {
  if (!date || queryClient.getQueryData(getDailyRecordQueryKey(date)) !== undefined) {
    return Promise.resolve();
  }
  return queryClient.prefetchQuery({
    ...createDailyRecordQueryOptions(dailyRecord, date, queryClient, false),
    staleTime: 30 * 1000,
  });
};

/** One remote read of the day, published through its query: what a refresh or a recovery needs. */
export const fetchRemoteDailyRecordQuery = (
  queryClient: QueryClient,
  dailyRecord: DailyRecordReader,
  date: string
): Promise<DailyRecordQueryResult> =>
  queryClient.fetchQuery({
    ...createDailyRecordQueryOptions(dailyRecord, date, queryClient, true),
    staleTime: 0,
  });

/** Publishes a server read after a rejected command without acknowledging pending writes. */
export const setAuthoritativeDailyRecordRead = (
  queryClient: QueryClient,
  date: string,
  record: DailyRecord
) =>
  queryClient.setQueryData<DailyRecordQueryResult>(getDailyRecordQueryKey(date), previous => {
    const selected = applyPendingExplicitCensusPatch(
      date,
      record,
      previous?.record ?? undefined,
      hasSamePatientEpisodeIdentity
    );
    return createQueryResultFromRecord(date, selected, {
      ...createDefaultRuntime(date, record),
      serverConfirmed: true,
      baseSource: 'remote',
      consistencyState: 'remote_authoritative',
      sourceOfTruth: selected === record ? 'remote' : 'local',
      observabilityTags: ['daily_record', 'read', 'remote_confirmed'],
    });
  });

export const setDailyRecordQueryData = (
  queryClient: QueryClient,
  date: string,
  updater: DailyRecord | null | ((previous: DailyRecord | null) => DailyRecord | null)
) => {
  queryClient.setQueryData<DailyRecordQueryResult>(getDailyRecordQueryKey(date), previous => {
    const previousResult = previous || createQueryResultFromRecord(date, null);
    const nextRecord = typeof updater === 'function' ? updater(previousResult.record) : updater;
    return createQueryResultFromRecord(
      date,
      nextRecord,
      nextRecord
        ? createDefaultRuntime(date, nextRecord)
        : previousResult.runtime.availabilityState === 'temporarily_unavailable'
          ? { ...previousResult.runtime, serverConfirmed: false }
          : createDefaultRuntime(date, null)
    );
  });
};

export const invalidateDailyRecordQuery = (queryClient: QueryClient, date?: string) => {
  if (date) {
    queryClient.invalidateQueries({ queryKey: getDailyRecordQueryKey(date) });
    return;
  }

  queryClient.invalidateQueries({ queryKey: queryKeys.dailyRecord.all });
};

export const applyOptimisticDailyRecordPatch = (
  previousRecord: DailyRecord,
  partial: DailyRecordPatch
) => {
  const updatedRecord = applyPatches(previousRecord, partial);
  updatedRecord.lastUpdated = new Date().toISOString();
  return updatedRecord;
};
