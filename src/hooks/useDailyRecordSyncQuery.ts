import {
  trackCensusWrite,
  isCensusSyncProtected,
  SYNC_READ_ONLY_MESSAGE,
} from '@/hooks/useCensusSyncProtection';
import {
  captureAuthoringSession,
  guardAuthoringSession,
  type AuthoringSession,
  isAuthoringSessionCurrent,
} from '@/services/session/authoringSession';
import {
  useCensusBootstrapPerf,
  useCensusDayChangeTiming,
  useCensusRecordPerf,
} from '@/hooks/useCensusRecordPerf';
import {
  dailyActionNow,
  recordDailyActionTiming,
} from '@/services/observability/dailyActionTiming';

import { executeSyncDailyRecord } from '@/application/daily-record/syncDailyRecordUseCase';
import { useCallback, useMemo, useEffect, useRef } from 'react';
import {
  useDailyRecordQuery,
  useSaveDailyRecordMutation,
  usePatchDailyRecordMutation,
} from './useDailyRecordQuery';
import { useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '../config/queryClient';
import { UseDailyRecordSyncResult } from '@/context/dailyRecordContextContracts';
import type { ApplyDailyRecordPatchOptions } from '@/application/shared/dailyRecordCoreContracts';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import { useRepositories } from '@/context/RepositoryContext';
import { useNotification } from '@/context/UIContext';
import { useVersion } from '@/context/VersionContext';
import {
  presentSyncOutcomeFeedback,
  resolvePatchOutcomeFeedback,
  resolvePatchErrorFeedback,
  resolveSaveErrorFeedback,
  resolveSaveOutcomeFeedback,
} from '@/hooks/controllers/dailyRecordSyncNotificationController';
import {
  assertDailyRecordWriteAccepted,
  DailyRecordWriteBlockedOutcomeError,
} from '@/hooks/controllers/dailyRecordWriteOutcomeGuard';
import { resolveDailyRecordSyncStatus } from '@/hooks/controllers/dailyRecordSyncStatusController';
import { presentDailyRecordRefreshOutcome } from '@/hooks/controllers/dailyRecordRefreshOutcomeController';
import { dailyRecordSyncLogger } from '@/hooks/hookLoggers';
import { dailyRecordObservability } from '@/services/repositories/dailyRecordOperationalTelemetry';
import {
  fetchRemoteDailyRecordQuery,
  setDailyRecordQueryData,
} from '@/hooks/controllers/dailyRecordQueryController';
import { DailyRecordFreshnessGateError } from '@/hooks/controllers/dailyRecordFreshnessGateController';
import type { RemoteSyncRuntimeStatus } from '@/services/repositories/repositoryConfig';
import {
  resolveDailyRecordBootstrapPhase,
  type DailyRecordBootstrapPhase,
} from '@/hooks/controllers/dailyRecordBootstrapController';
import {
  useDeferredRemoteHydration,
  usePostDeployRecentRecordRefresh,
  useTodayEmptyDailyRecordRecovery,
} from '@/hooks/useDailyRecordSyncQuerySupport';

// Unstarted mutations have no author; started writes belong to their captured session.
const isCurrentWrite = (session?: AuthoringSession): boolean =>
  session !== undefined && isAuthoringSessionCurrent(session);

export const useDailyRecordSyncQuery = (
  currentDateString: string,
  remoteSyncStatus: RemoteSyncRuntimeStatus = 'local_only'
): UseDailyRecordSyncResult => {
  const queryClient = useQueryClient();
  const { dailyRecord } = useRepositories();
  const { checkVersion } = useVersion();
  const effectiveRemoteSyncStatus = useDeferredRemoteHydration(currentDateString, remoteSyncStatus);

  // 1. Fetching
  const {
    data: record,
    runtime: recordRuntime,
    dataUpdatedAt,
    isFetching: isRecordFetching,
    isError: isRecordError,
    fetchStatus: recordFetchStatus,
    refetch,
  } = useDailyRecordQuery(currentDateString, false, effectiveRemoteSyncStatus, remoteSyncStatus);

  useCensusRecordPerf(currentDateString, record?.date, recordRuntime?.sourceOfTruth);

  // Monitor version in incoming records
  useEffect(() => {
    if (record?.schemaVersion) {
      checkVersion(record.schemaVersion);
    }
  }, [record, checkVersion]);

  // 2. Mutations
  const saveMutation = useSaveDailyRecordMutation();
  const patchMutation = usePatchDailyRecordMutation(currentDateString);
  const pendingRefetchTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef(true);
  const refreshRequestIdRef = useRef(0);

  const clearPendingRefetchTimeout = useCallback(() => {
    if (pendingRefetchTimeoutRef.current !== null) {
      clearTimeout(pendingRefetchTimeoutRef.current);
      pendingRefetchTimeoutRef.current = null;
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      clearPendingRefetchTimeout();
    };
  }, [clearPendingRefetchTimeout]);

  const isRecordPending = isRecordFetching || recordFetchStatus === 'paused';
  const bootstrapPhase: DailyRecordBootstrapPhase = resolveDailyRecordBootstrapPhase({
    remoteSyncStatus,
    currentDateString,
    isError: isRecordError,
    isFetching: isRecordPending,
    record,
    runtime: recordRuntime,
    gracePeriodExpired: recordRuntime?.availabilityState === 'temporarily_unavailable',
  });

  useCensusBootstrapPerf(currentDateString, bootstrapPhase);
  useCensusDayChangeTiming(currentDateString, record?.date, bootstrapPhase);

  const readRemoteRecord = useCallback(
    (date: string) => fetchRemoteDailyRecordQuery(queryClient, dailyRecord, date),
    [queryClient, dailyRecord]
  );
  const runRemoteSync = useCallback(
    (date: string) => executeSyncDailyRecord({ date, read: readRemoteRecord }),
    [readRemoteRecord]
  );

  useTodayEmptyDailyRecordRecovery({
    bootstrapPhase,
    remoteSyncStatus,
    isFetching: isRecordPending,
    currentDateString,
    record,
    runRemoteSync,
  });

  usePostDeployRecentRecordRefresh({
    remoteSyncStatus: effectiveRemoteSyncStatus,
    readRemoteRecord,
  });

  // 3. Status Mapping
  const patchAuthor = patchMutation.variables?.options.authoringSession;
  // Preserve warnings from pending writes, but never present a prior day's
  // successful save as confirmation for the selected census.
  const currentMutations = [
    ...(isCurrentWrite(saveMutation.variables?.authoringSession) &&
    (!saveMutation.isSuccess ||
      saveMutation.data?.result.state !== 'confirmed' ||
      saveMutation.variables?.record?.date === currentDateString)
      ? [saveMutation]
      : []),
    ...(isCurrentWrite(patchAuthor) &&
    (!patchMutation.isSuccess ||
      patchMutation.data?.result.state !== 'confirmed' ||
      patchMutation.variables?.date === currentDateString)
      ? [patchMutation]
      : []),
  ];
  const syncStatus = resolveDailyRecordSyncStatus(currentMutations);

  const lastSyncTime = useMemo(
    () => (dataUpdatedAt ? new Date(dataUpdatedAt) : null),
    [dataUpdatedAt]
  );

  const { error: notifyError, success, warning } = useNotification();

  // 4. Compatibility handlers. They depend on `mutateAsync`, which is stable,
  // not on the mutation result, which changes on every pending/success step.
  const { mutateAsync: saveRecord } = saveMutation;
  const { mutateAsync: applyPatch } = patchMutation;
  const saveAndUpdate = useCallback(
    async (updatedRecord: DailyRecord, baseRecord?: DailyRecord) => {
      const authoringSession = captureAuthoringSession();
      try {
        if (isCensusSyncProtected())
          throw new DailyRecordFreshnessGateError(SYNC_READ_ONLY_MESSAGE);
        const payload = await saveRecord({
          record: updatedRecord,
          authoringSession,
          baseRecord,
          expectedLastUpdated: baseRecord?.lastUpdated,
        });
        if (isCurrentWrite(authoringSession)) {
          presentSyncOutcomeFeedback(resolveSaveOutcomeFeedback(payload.result), 'Guardado', {
            error: notifyError,
            success,
            warning,
          });
        }
        assertDailyRecordWriteAccepted(payload.result);
      } catch (err) {
        if (!isCurrentWrite(authoringSession)) throw err;
        if (err instanceof DailyRecordFreshnessGateError) {
          if (err.presentation !== 'silent') {
            warning('Censo en actualización', err.message);
          }
          throw err;
        }

        if (err instanceof DailyRecordWriteBlockedOutcomeError) {
          throw err;
        }

        const feedback = resolveSaveErrorFeedback(err);
        notifyError(feedback.title, feedback.message);

        if (feedback.shouldLog) {
          dailyRecordSyncLogger.error(feedback.logLabel || 'Save blocked', err);
        }

        if (feedback.refetchDelayMs) {
          clearPendingRefetchTimeout();
          pendingRefetchTimeoutRef.current = setTimeout(() => {
            refetch();
            pendingRefetchTimeoutRef.current = null;
          }, feedback.refetchDelayMs);
        }
        throw err;
      }
    },
    [saveRecord, notifyError, success, refetch, clearPendingRefetchTimeout, warning]
  );

  const patchRecord = useCallback(
    async (partial: DailyRecordPatch, options?: ApplyDailyRecordPatchOptions) => {
      const authoringSession = captureAuthoringSession();
      const startedAt = dailyActionNow();
      try {
        if (isCensusSyncProtected())
          throw new DailyRecordFreshnessGateError(SYNC_READ_ONLY_MESSAGE);
        const input = {
          date: currentDateString,
          partial,
          ...(options?.consistency === 'remote_confirmed' ||
          options?.intentionalBedClear ||
          options?.specialtyIntent
            ? {
                options: {
                  requireConfirmedRecord: true,
                  ...(options.baseRecord ? { baseRecord: options.baseRecord } : {}),
                  requireRemoteAuthorityFirst: true,
                  ...(options.requireAtomicCas ||
                  (options.optimisticRemoteConfirmed && !options.intentionalBedClear)
                    ? { requireAtomicCas: true }
                    : {}),
                  ...(options.optimisticRemoteConfirmed ? { optimisticRemoteConfirmed: true } : {}),
                  ...(options.clinicalCribCreate
                    ? { clinicalCribCreate: options.clinicalCribCreate }
                    : {}),
                  ...(options.intentionalBedClear
                    ? { intentionalBedClear: options.intentionalBedClear }
                    : {}),
                  ...(options.specialtyIntent ? { specialtyIntent: options.specialtyIntent } : {}),
                },
              }
            : {}),
        };
        const payload = await applyPatch({
          ...input,
          options: { ...('options' in input ? input.options : {}), authoringSession },
        });
        if (isCurrentWrite(authoringSession)) {
          presentSyncOutcomeFeedback(resolvePatchOutcomeFeedback(payload.result), 'Actualización', {
            error: notifyError,
            success,
            warning,
          });
        }
        assertDailyRecordWriteAccepted(payload.result);
        // Accepted edits only: a refused one is timed once, in the catch below.
        if (isCurrentWrite(authoringSession)) {
          const confirmed = !!payload.result && payload.result.state === 'confirmed';
          recordDailyActionTiming('census_edit_saved', startedAt, confirmed);
        }
      } catch (err) {
        if (!isCurrentWrite(authoringSession)) throw err;
        recordDailyActionTiming('census_edit_saved', startedAt, false);
        if (err instanceof DailyRecordFreshnessGateError) {
          if (err.presentation !== 'silent') {
            warning('Censo en actualización', err.message);
          }
          throw err;
        }

        if (err instanceof DailyRecordWriteBlockedOutcomeError) {
          throw err;
        }

        const feedback = resolvePatchErrorFeedback(err);
        notifyError(feedback.title, feedback.message);
        if (feedback.shouldLog) {
          dailyRecordSyncLogger.error(feedback.logLabel || 'Patch failed', err);
        }
        throw err;
      }
    },
    [currentDateString, applyPatch, notifyError, success, warning]
  );

  const setRecord = useCallback(
    (updater: DailyRecord | null | ((prev: DailyRecord | null) => DailyRecord | null)) => {
      const key = queryKeys.dailyRecord.byDate(currentDateString);
      setDailyRecordQueryData(queryClient, currentDateString, updater);
      queryClient.invalidateQueries({ queryKey: key });
    },
    [queryClient, currentDateString]
  );

  const refresh = useCallback(() => {
    const requestId = ++refreshRequestIdRef.current;
    const session = guardAuthoringSession();
    const isCurrent = () =>
      isMountedRef.current && requestId === refreshRequestIdRef.current && session.isCurrent();

    void runRemoteSync(currentDateString)
      .then(outcome => {
        if (!isCurrent()) return;

        dailyRecordObservability.recordOutcome('refresh_daily_record', outcome, {
          date: currentDateString,
        });
        presentSyncOutcomeFeedback(presentDailyRecordRefreshOutcome(outcome), 'Sincronización', {
          error: notifyError,
          success,
          warning,
        });
      })
      .catch(error => {
        if (!isCurrent()) return;

        dailyRecordObservability.recordError(
          'refresh_daily_record',
          error,
          {
            code: 'daily_record_refresh_failed',
            message: 'No fue posible completar la sincronización remota del registro del día.',
            severity: 'warning',
            userSafeMessage:
              'No fue posible completar la sincronización remota. Se mantuvo la copia local actual.',
          },
          {
            date: currentDateString,
          }
        );
        warning(
          'Sincronización',
          'No fue posible completar la sincronización remota. Se mantuvo la copia local actual.'
        );
      });
  }, [currentDateString, notifyError, runRemoteSync, success, warning]);

  const writes = useMemo(
    () => ({
      saveAndUpdate: (...args: Parameters<typeof saveAndUpdate>) =>
        trackCensusWrite(saveAndUpdate(...args)),
      patchRecord: (...args: Parameters<typeof patchRecord>) =>
        trackCensusWrite(patchRecord(...args)),
    }),
    [saveAndUpdate, patchRecord]
  );

  return {
    record: record ?? null,
    setRecord,
    syncStatus,
    hasSaveException: currentMutations.some(mutation => mutation.isError),
    lastSyncTime,
    bootstrapPhase,
    ...writes,
    refresh,
  };
};
