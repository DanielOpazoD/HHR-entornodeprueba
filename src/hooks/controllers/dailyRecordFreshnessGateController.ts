import type { QueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/config/queryClient';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordQueryResult } from '@/services/repositories/contracts/dailyRecordQueries';
import { dailyRecordObservability } from '@/services/repositories/dailyRecordOperationalTelemetry';
import { buildHydratedRemoteClinicalFieldLocks } from '@/hooks/controllers/dailyRecordHydratedRemotePatchRiskController';
import type { HydratedRemoteClinicalFieldLocksByBedId } from '@/hooks/controllers/dailyRecordHydratedRemotePatchRiskController';
import {
  recordClinicalInputsBlockCompleted,
  recordClinicalInputsBlockFailed,
  recordClinicalInputsBlockStarted,
} from '@/hooks/controllers/dailyRecordFreshnessGateTelemetryController';
import { applyDailyRecordRemoteConfirmation } from '@/hooks/controllers/dailyRecordRemoteConfirmationController';
import { toRecordTimestamp } from '@/services/repositories/contracts/dailyRecordConsistency';
import { retainedPointReadPublication } from '@/hooks/controllers/dailyRecordPointReadPublication';
import { isServerConfirmedRead } from '@/hooks/controllers/dailyRecordQueryResultPrecedence';
import { onSessionChange } from '@/services/session/sessionStorageTransition';

export const didDailyRecordFreshnessHydrateNewerRemote = (
  result: DailyRecordQueryResult
): boolean => {
  const conflictSummary = result.runtime.conflictSummary;
  if (conflictSummary?.kind !== 'hydrated_from_remote') {
    return false;
  }

  return (
    toRecordTimestamp(conflictSummary.remoteTimestamp) >
    toRecordTimestamp(conflictSummary.localTimestamp)
  );
};

export class DailyRecordFreshnessGateError extends Error {
  readonly presentation: 'warning' | 'silent';

  constructor(message: string, options?: { presentation?: 'warning' | 'silent' }) {
    super(message);
    this.name = 'DailyRecordFreshnessGateError';
    this.presentation = options?.presentation ?? 'warning';
  }
}

export type DailyRecordFreshnessStatus =
  | 'fresh_remote_confirmed'
  | 'stale_due_to_inactivity'
  | 'refreshing_on_resume'
  | 'blocked_until_remote_check';

export const DAILY_RECORD_RESUME_STALE_THRESHOLD_MS = 5 * 60 * 1000;

interface DailyRecordFreshnessState {
  status: DailyRecordFreshnessStatus;
  confirmedResumeEpoch: number;
  lastRemoteConfirmedAt?: number;
  remoteHydratedNewerRecord: boolean;
  clinicalFieldLocksByBedId: HydratedRemoteClinicalFieldLocksByBedId;
  lastConfirmedRecord?: DailyRecord | null;
  blockedStartedAt?: number;
  refreshPromise?: Promise<DailyRecordQueryResult>;
}

interface EnsureDailyRecordRemoteFreshnessInput {
  date: string;
  queryClient: QueryClient;
  queryFn: () => Promise<DailyRecordQueryResult>;
  structuralSharing?: (previous: unknown, incoming: unknown) => unknown;
  reason: 'resume' | 'clinical_patch' | 'clinical_save';
  now?: number;
}

let hiddenSince: number | null = null;
let resumeEpoch = 0;
let lastStaleResumeAt: number | undefined;
const MAX_FRESHNESS_TRACKED_DATES = 60;
const freshnessByDate = new Map<string, DailyRecordFreshnessState>();
const freshnessListeners = new Set<() => void>();

const getNow = (): number => Date.now();
const getDailyRecordFreshnessQueryKey = (date: string) => queryKeys.dailyRecord.byDate(date);

const notifyFreshnessListeners = (): void => {
  freshnessListeners.forEach(listener => listener());
};

const setFreshnessStatus = (
  state: DailyRecordFreshnessState,
  status: DailyRecordFreshnessStatus
): void => {
  if (state.status === status) {
    return;
  }

  state.status = status;
  notifyFreshnessListeners();
};

const getOrCreateFreshnessState = (date: string): DailyRecordFreshnessState => {
  const existing = freshnessByDate.get(date);
  if (existing) {
    // Refresh recency order for bounded LRU eviction.
    freshnessByDate.delete(date);
    freshnessByDate.set(date, existing);
    return existing;
  }

  const state: DailyRecordFreshnessState = {
    status: resumeEpoch > 0 ? 'stale_due_to_inactivity' : 'fresh_remote_confirmed',
    confirmedResumeEpoch: resumeEpoch > 0 ? resumeEpoch - 1 : resumeEpoch,
    remoteHydratedNewerRecord: false,
    clinicalFieldLocksByBedId: {},
  };
  if (state.status === 'stale_due_to_inactivity') {
    recordClinicalInputsBlockStarted(
      date,
      state,
      lastStaleResumeAt ?? getNow(),
      'stale_due_to_inactivity',
      resumeEpoch
    );
  }
  if (freshnessByDate.size >= MAX_FRESHNESS_TRACKED_DATES) {
    for (const [candidateDate, candidateState] of freshnessByDate) {
      if (candidateState.status !== 'refreshing_on_resume' && !candidateState.refreshPromise) {
        freshnessByDate.delete(candidateDate);
        if (freshnessByDate.size < MAX_FRESHNESS_TRACKED_DATES) break;
      }
    }
  }
  freshnessByDate.set(date, state);
  return state;
};

export const subscribeDailyRecordFreshness = (listener: () => void): (() => void) => {
  freshnessListeners.add(listener);
  return () => {
    freshnessListeners.delete(listener);
  };
};

export const markDailyRecordTabHidden = (now: number = getNow()): void => {
  hiddenSince = now;
};

export const markDailyRecordTabVisible = (
  now: number = getNow()
): { stale: boolean; inactiveForMs: number; resumeEpoch: number } => {
  const inactiveForMs = hiddenSince === null ? 0 : now - hiddenSince;
  hiddenSince = null;

  if (inactiveForMs < DAILY_RECORD_RESUME_STALE_THRESHOLD_MS) {
    return { stale: false, inactiveForMs, resumeEpoch };
  }

  resumeEpoch += 1;
  lastStaleResumeAt = now;
  freshnessByDate.forEach((state, date) => {
    if (state.status !== 'refreshing_on_resume') {
      state.status = 'stale_due_to_inactivity';
      state.remoteHydratedNewerRecord = false;
      recordClinicalInputsBlockStarted(date, state, now, 'stale_due_to_inactivity', resumeEpoch);
    }
  });
  notifyFreshnessListeners();

  dailyRecordObservability.recordEvent('daily_record_resume_refresh_started', 'degraded', {
    runtimeState: 'recoverable',
    issues: ['La pestaña estuvo inactiva y requiere confirmar Firebase antes de editar.'],
    context: {
      inactiveForMs,
      resumeEpoch,
    },
  });

  return { stale: true, inactiveForMs, resumeEpoch };
};

export const getDailyRecordFreshnessStatus = (date: string): DailyRecordFreshnessStatus =>
  getOrCreateFreshnessState(date).status;

export const didDailyRecordFreshnessHydrateNewerRemoteForDate = (date: string): boolean =>
  getOrCreateFreshnessState(date).remoteHydratedNewerRecord;

export const getDailyRecordLastRemoteConfirmedAt = (date: string): number | undefined =>
  getOrCreateFreshnessState(date).lastRemoteConfirmedAt;

export const getDailyRecordClinicalFieldLocksByBedId = (
  date: string
): HydratedRemoteClinicalFieldLocksByBedId =>
  getOrCreateFreshnessState(date).clinicalFieldLocksByBedId;

export const markDailyRecordStaleBaseline = (date: string, record: DailyRecord | null): void => {
  if (!record) return;
  const state = getOrCreateFreshnessState(date);
  state.lastConfirmedRecord = record;
};

export const markDailyRecordRemoteConfirmed = (
  date: string,
  params: {
    source: 'query' | 'subscription' | 'manual_refresh' | 'write';
    remoteLastUpdated?: string;
    confirmedAt?: number;
    remoteHydratedNewerRecord?: boolean;
    previousRecord?: DailyRecord | null;
    confirmedRecord?: DailyRecord | null;
  }
): void => {
  const state = getOrCreateFreshnessState(date);
  const confirmedAt = params.confirmedAt ?? getNow();
  const blockedForMs = recordClinicalInputsBlockCompleted(
    date,
    state,
    confirmedAt,
    params.source,
    resumeEpoch
  );
  const hadRemoteConfirmed = typeof state.lastRemoteConfirmedAt === 'number';
  const statusChanged = state.status !== 'fresh_remote_confirmed';
  state.confirmedResumeEpoch = resumeEpoch;
  state.lastRemoteConfirmedAt = confirmedAt;
  applyDailyRecordRemoteConfirmation(state, params);
  setFreshnessStatus(state, 'fresh_remote_confirmed');
  if (!statusChanged && !hadRemoteConfirmed) {
    notifyFreshnessListeners();
  }
  if (typeof blockedForMs === 'number') {
    dailyRecordObservability.recordEvent('daily_record_resume_refresh_completed', 'success', {
      issues: [],
      context: {
        date,
        source: params.source,
        resumeEpoch,
        remoteLastUpdated: params.remoteLastUpdated,
        blockedForMs,
      },
    });
  }
};

const requiresRemoteFreshness = (date: string): boolean => {
  const state = getOrCreateFreshnessState(date);
  return state.confirmedResumeEpoch !== resumeEpoch;
};

export const ensureDailyRecordRemoteFreshness = ({
  date,
  queryClient,
  queryFn,
  structuralSharing,
  reason,
  now = getNow(),
}: EnsureDailyRecordRemoteFreshnessInput): Promise<DailyRecordQueryResult> => {
  const state = getOrCreateFreshnessState(date);
  const hasExpiredRemoteConfirmation =
    typeof state.lastRemoteConfirmedAt === 'number' &&
    now - state.lastRemoteConfirmedAt >= DAILY_RECORD_RESUME_STALE_THRESHOLD_MS;
  if (!requiresRemoteFreshness(date) && !hasExpiredRemoteConfirmation) {
    const current = queryClient.getQueryData<DailyRecordQueryResult>(
      getDailyRecordFreshnessQueryKey(date)
    );
    if (current) {
      return Promise.resolve(current);
    }
    return queryClient.fetchQuery({
      queryKey: getDailyRecordFreshnessQueryKey(date),
      queryFn,
      structuralSharing,
      staleTime: 0,
    });
  }

  if (state.refreshPromise) {
    return state.refreshPromise;
  }

  const previousResult = queryClient.getQueryData<DailyRecordQueryResult>(
    getDailyRecordFreshnessQueryKey(date)
  );

  if (reason === 'clinical_patch' || reason === 'clinical_save') {
    dailyRecordObservability.recordEvent(
      'daily_record_clinical_patch_blocked_until_fresh',
      'degraded',
      {
        runtimeState: 'recoverable',
        issues: ['Se difirió una edición clínica hasta confirmar frescura remota.'],
        context: {
          date,
          reason,
          resumeEpoch,
        },
      }
    );
  }

  recordClinicalInputsBlockStarted(date, state, now, 'refreshing_on_resume', resumeEpoch);
  setFreshnessStatus(state, 'refreshing_on_resume');
  const refreshPromise = queryClient
    .fetchQuery({
      queryKey: getDailyRecordFreshnessQueryKey(date),
      queryFn,
      structuralSharing,
      staleTime: 0,
    })
    .then(fetched => {
      const result =
        queryClient.getQueryData<DailyRecordQueryResult>(getDailyRecordFreshnessQueryKey(date)) ??
        fetched;
      const retained = retainedPointReadPublication(fetched);
      const retainsFreshConfirmation =
        !requiresRemoteFreshness(date) &&
        typeof state.lastRemoteConfirmedAt === 'number' &&
        getNow() - state.lastRemoteConfirmedAt < DAILY_RECORD_RESUME_STALE_THRESHOLD_MS;
      if (!isServerConfirmedRead(result) || (retained && !retainsFreshConfirmation)) {
        setFreshnessStatus(state, 'blocked_until_remote_check');
        const blockedForMs = recordClinicalInputsBlockFailed(
          date,
          state,
          reason,
          getNow(),
          resumeEpoch
        );
        // Recovers by itself on the next confirmed read. A refused edit reports its own failure.
        dailyRecordObservability.recordEvent('daily_record_resume_refresh_failed', 'degraded', {
          runtimeState: 'blocked',
          issues: ['No se pudo confirmar Firebase antes de aceptar una edición clínica.'],
          context: {
            date,
            reason,
            resumeEpoch,
            consistencyState: result.runtime.consistencyState,
            conflictKind: result.runtime.conflictSummary?.kind,
            blockedForMs,
          },
        });
        throw new DailyRecordFreshnessGateError(
          'Estamos verificando los últimos datos. Intente nuevamente en unos segundos.'
        );
      }

      if (retained) return result;

      const completedAt = getNow();
      const blockedForMs =
        recordClinicalInputsBlockCompleted(
          date,
          state,
          completedAt,
          'freshness_query',
          resumeEpoch
        ) ?? 0;
      state.confirmedResumeEpoch = resumeEpoch;
      state.lastRemoteConfirmedAt = completedAt;
      state.remoteHydratedNewerRecord =
        result.runtime.sourceOfTruth === 'remote' &&
        didDailyRecordFreshnessHydrateNewerRemote(result);
      state.clinicalFieldLocksByBedId = state.remoteHydratedNewerRecord
        ? buildHydratedRemoteClinicalFieldLocks({
            previousRecord: previousResult?.record,
            hydratedRecord: result.record,
          })
        : {};
      setFreshnessStatus(state, 'fresh_remote_confirmed');

      dailyRecordObservability.recordEvent('daily_record_resume_refresh_completed', 'success', {
        issues: [],
        context: {
          date,
          reason,
          resumeEpoch,
          consistencyState: result.runtime.consistencyState,
          sourceOfTruth: result.runtime.sourceOfTruth,
          blockedForMs,
        },
      });

      const remoteNewerSummary = result.runtime.conflictSummary;
      if (state.remoteHydratedNewerRecord && remoteNewerSummary) {
        dailyRecordObservability.recordEvent(
          'daily_record_resume_refresh_remote_newer',
          'success',
          {
            issues: [],
            context: {
              date,
              reason,
              localTimestamp: remoteNewerSummary.localTimestamp,
              remoteTimestamp: remoteNewerSummary.remoteTimestamp,
            },
          }
        );
      }

      return result;
    })
    .catch(error => {
      if (!(error instanceof DailyRecordFreshnessGateError)) {
        setFreshnessStatus(state, 'blocked_until_remote_check');
        dailyRecordObservability.recordError(
          'daily_record_resume_refresh_failed',
          error,
          {
            code: 'daily_record_resume_refresh_failed',
            message: 'No fue posible confirmar Firebase al reactivar la pestaña.',
            severity: 'warning',
            userSafeMessage:
              'Estamos sincronizando los últimos datos. La edición clínica se habilitará automáticamente.',
          },
          {
            date,
            context: {
              reason,
              resumeEpoch,
            },
          }
        );
      }
      throw error;
    })
    .finally(() => {
      const current = freshnessByDate.get(date);
      if (current?.refreshPromise === refreshPromise) {
        current.refreshPromise = undefined;
      }
    });

  state.refreshPromise = refreshPromise;
  return refreshPromise;
};

export const resetDailyRecordFreshnessGateForTests = (): void => {
  hiddenSince = null;
  resumeEpoch = 0;
  lastStaleResumeAt = undefined;
  freshnessByDate.clear();
  freshnessListeners.clear();
};

onSessionChange(() => {
  hiddenSince = null;
  lastStaleResumeAt = undefined;
  freshnessByDate.clear();
  notifyFreshnessListeners();
});
