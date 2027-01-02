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
import { recordCensusAvailability } from '@/shared/runtime/censusStartupPerf';
import { flushPerfReport, markPerf } from '@/shared/runtime/perfAudit';
import {
  dailyActionNow,
  recordDailyActionTiming,
} from '@/services/observability/dailyActionTiming';

import { executeSyncDailyRecord } from '@/application/daily-record/syncDailyRecordUseCase';
import { useCallback, useMemo, useEffect, useRef, useState } from 'react';
import {
  useDailyRecordQuery,
  useSaveDailyRecordMutation,
  usePatchDailyRecordMutation,
} from './useDailyRecordQuery';
import { useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '../config/queryClient';
import type {
  UseDailyRecordSyncResult,
  DailyRecordPersistenceActions,
  SyncStatus,
} from '@/context/dailyRecordContextContracts';
import type { ApplyDailyRecordPatchOptions } from '@/application/shared/dailyRecordCoreContracts';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PartialUpdateDailyRecordOptions } from '@/services/repositories/contracts/dailyRecordCommands';
import type { DailyRecordWriteResult } from '@/services/repositories/contracts/dailyRecordResults';
import { serverDecidedWrite } from '@/services/repositories/contracts/dailyRecordWriteIntent';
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

// Only explicit server decisions carry their clinical intent and base through the write boundary.
export const censusPatchOptions = (
  authoringSession: AuthoringSession,
  options: ApplyDailyRecordPatchOptions = {}
): PartialUpdateDailyRecordOptions => {
  const {
    consistency,
    intentionalBedClear,
    specialtyIntent,
    optimisticRemoteConfirmed,
    requireAtomicCas,
    clinicalCribCreate,
    baseRecord,
  } = options;
  if (consistency !== 'remote_confirmed' && !intentionalBedClear && !specialtyIntent)
    return { authoringSession };

  return {
    authoringSession,
    ...serverDecidedWrite.confirmed(),
    ...(baseRecord && { baseRecord }),
    ...((requireAtomicCas || (optimisticRemoteConfirmed && !intentionalBedClear)) && {
      requireAtomicCas: true,
    }),
    ...(optimisticRemoteConfirmed && { optimisticRemoteConfirmed }),
    ...(clinicalCribCreate && { clinicalCribCreate }),
    ...(intentionalBedClear && { intentionalBedClear }),
    ...(specialtyIntent && { specialtyIntent }),
  };
};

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
  const pendingRefetch = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const refreshRequestIdRef = useRef(0);
  useEffect(
    () => () => {
      refreshRequestIdRef.current++;
      clearTimeout(pendingRefetch.current);
    },
    [currentDateString]
  );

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
  // Keep pending warnings across days. A confirmation belongs only to the selected day.
  const currentMutations = [saveMutation, patchMutation].filter(
    ({ variables, isSuccess, data }) => {
      if (!variables) return false;
      const save = 'record' in variables;
      const author = save ? variables.authoringSession : variables.options.authoringSession;
      if (!author || !isAuthoringSessionCurrent(author)) return false;
      return (
        !isSuccess ||
        data?.result.state !== 'confirmed' ||
        (save ? variables.record.date : variables.date) === currentDateString
      );
    }
  );
  const syncStatus = resolveDailyRecordSyncStatus(currentMutations);

  const lastSyncTime = useMemo(
    () => (dataUpdatedAt ? new Date(dataUpdatedAt) : null),
    [dataUpdatedAt]
  );

  const { error: notifyError, success, warning } = useNotification();

  // Depend only on the stable mutation callbacks, not on each pending/success update.
  const { mutateAsync: saveRecord } = saveMutation;
  const { mutateAsync: applyPatch } = patchMutation;
  const writes = useMemo<DailyRecordPersistenceActions>(() => {
    const runWrite = async (
      kind: 'save' | 'patch',
      write: (session: AuthoringSession) => Promise<{ result: DailyRecordWriteResult }>
    ) => {
      const session = captureAuthoringSession();
      const patch = kind === 'patch';
      const startedAt = patch ? dailyActionNow() : 0;
      try {
        if (isCensusSyncProtected())
          throw new DailyRecordFreshnessGateError(SYNC_READ_ONLY_MESSAGE);
        const { result } = await write(session);
        if (isAuthoringSessionCurrent(session)) {
          const notice = patch
            ? resolvePatchOutcomeFeedback(result)
            : resolveSaveOutcomeFeedback(result);
          if (notice && notice.channel !== 'success') {
            presentSyncOutcomeFeedback(notice, patch ? 'Actualización' : 'Guardado', {
              error: notifyError,
              success,
              warning,
            });
          }
        }
        assertDailyRecordWriteAccepted(result);
        if (patch && isAuthoringSessionCurrent(session))
          recordDailyActionTiming('census_edit_saved', startedAt, result?.state === 'confirmed');
      } catch (err) {
        if (!isAuthoringSessionCurrent(session)) throw err;
        if (patch) recordDailyActionTiming('census_edit_saved', startedAt, false);
        if (err instanceof DailyRecordFreshnessGateError) {
          if (err.presentation !== 'silent') warning('Censo en actualización', err.message);
        } else if (!(err instanceof DailyRecordWriteBlockedOutcomeError)) {
          const feedback = patch ? resolvePatchErrorFeedback(err) : resolveSaveErrorFeedback(err);
          notifyError(feedback.title, feedback.message);
          if (feedback.shouldLog)
            dailyRecordSyncLogger.error(feedback.logLabel || 'Write failed', err);
          if (!patch && feedback.refetchDelayMs) {
            clearTimeout(pendingRefetch.current);
            pendingRefetch.current = setTimeout(() => {
              if (isAuthoringSessionCurrent(session)) void refetch();
            }, feedback.refetchDelayMs);
          }
        }
        throw err;
      }
    };
    return {
      saveAndUpdate: (record, baseRecord) =>
        trackCensusWrite(
          runWrite('save', authoringSession =>
            saveRecord({
              record,
              authoringSession,
              baseRecord,
              expectedLastUpdated: baseRecord?.lastUpdated,
            })
          )
        ),
      patchRecord: (partial, options) =>
        trackCensusWrite(
          runWrite('patch', session =>
            applyPatch({
              date: currentDateString,
              partial,
              options: censusPatchOptions(session, options),
            })
          )
        ),
    };
  }, [currentDateString, saveRecord, applyPatch, notifyError, success, warning, refetch]);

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
    const isCurrent = () => requestId === refreshRequestIdRef.current && session.isCurrent();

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

export interface DailyRecordMutationFlags {
  isPending: boolean;
  isError: boolean;
  isSuccess: boolean;
  data?: { result: DailyRecordWriteResult };
}

export const resolveDailyRecordSyncStatus = (
  mutations: readonly DailyRecordMutationFlags[]
): SyncStatus => {
  if (mutations.some(mutation => mutation.isPending)) {
    return 'saving';
  }

  const states = mutations.map(mutation => {
    const result = mutation.data?.result;
    if (mutation.isError) return 'error';
    if (!result) return 'idle';
    const blocked = result.state === 'not_saved' && result.reason === 'blocked';
    if (!mutation.isSuccess && !blocked) return 'idle';
    if (result.state === 'confirmed') return 'saved';
    return result.state !== 'not_saved' && result.savedHere ? 'local' : 'error';
  });
  if (states.includes('error')) {
    return 'error';
  }

  if (states.includes('local')) return 'local';

  if (states.includes('saved')) {
    return 'saved';
  }

  return 'idle';
};

/** Observe availability without coupling diagnostics to the clinical sync coordinator. */
export function useCensusRecordPerf(date: string, recordDate?: string, source?: string): void {
  useEffect(() => {
    recordCensusAvailability(date, recordDate === date, source === 'local');
  }, [date, recordDate, source]);
}

/** Legacy diagnostic remains distinct from the verified visible-table contract. */
export function useCensusBootstrapPerf(date: string, phase: string): void {
  useEffect(() => {
    if (phase !== 'record_ready' && phase !== 'confirmed_empty') return;
    markPerf('daily-record:ready');
    void flushPerfReport(`daily-record:${phase}`);
  }, [date, phase]);
}

/**
 * Time from choosing another day to that day's census (or its confirmed absence) being committed
 * to the screen. The first day is the startup, measured on its own; a day left before it is shown
 * reports nothing, since that wait never ended.
 */
export function useCensusDayChangeTiming(
  date: string,
  recordDate: string | undefined,
  phase: DailyRecordBootstrapPhase
): void {
  // Taken during render so a day already in cache still counts the render that shows it.
  const [change, setChange] = useState<{ date: string; startedAt?: number }>({ date });
  if (change.date !== date) setChange({ date, startedAt: dailyActionNow() });
  const reported = useRef(change);

  useEffect(() => {
    if (change.date !== date || change.startedAt === undefined || reported.current === change) {
      return;
    }
    const shown = recordDate === date || phase === 'confirmed_empty';
    if (!shown && phase !== 'remote_record_timeout') return;
    reported.current = change;
    recordDailyActionTiming('census_day_change_ready', change.startedAt, shown);
  }, [change, date, recordDate, phase]);
}
