import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordQueryResult } from '@/services/repositories/contracts/dailyRecordQueries';
import { isFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import {
  createApplicationDegraded,
  createApplicationFailed,
  createApplicationPartial,
  createApplicationSuccess,
} from '@/shared/contracts/applicationOutcomeFactories';
import type { ApplicationOutcome } from '@/shared/contracts/applicationOutcomeTypes';

export type SyncDegradationReason = 'missing_remote_record' | 'remote_blocked';
export type SyncConflictSeverity = 'warning' | 'error';
export type SyncRetryStrategy = 'automatic_retry' | 'manual_retry' | 'manual_review';
export type SyncRecoveryAction =
  'review_remote_record' | 'continue_with_local_copy' | 'retry_sync' | 'escalate_support';

export interface SyncConflictDescriptor {
  kind: SyncDegradationReason | 'sync_failed';
  severity: SyncConflictSeverity;
  retryStrategy: SyncRetryStrategy;
  recommendedAction: SyncRecoveryAction;
  runbook: 'docs/RUNBOOK_SYNC_RESILIENCE.md';
}

export interface SyncOutcome {
  record: DailyRecord | null;
  degradationReason?: SyncDegradationReason;
  conflict?: SyncConflictDescriptor;
}

export interface SyncDailyRecordInput {
  date: string;
  /** One remote read of the day, published where the census shows it. */
  read: (date: string) => Promise<DailyRecordQueryResult>;
}

const syncWarning = (
  date: string,
  reason: SyncDegradationReason,
  message: string,
  userSafeMessage: string,
  read?: DailyRecordQueryResult
): ApplicationOutcome<SyncOutcome> => {
  const blocked = reason === 'remote_blocked';
  const outcome = blocked ? createApplicationDegraded : createApplicationPartial;
  const warning = {
    userSafeMessage,
    retryable: true,
    severity: 'warning' as const,
    telemetryTags: ['sync', reason],
  };
  return outcome<SyncOutcome>(
    {
      record: read?.record ?? null,
      degradationReason: reason,
      conflict: {
        kind: reason,
        severity: warning.severity,
        retryStrategy: blocked ? 'manual_review' : 'manual_retry',
        recommendedAction: blocked ? 'continue_with_local_copy' : 'review_remote_record',
        runbook: 'docs/RUNBOOK_SYNC_RESILIENCE.md',
      },
    },
    [{ kind: blocked ? 'remote_blocked' : 'not_found', message, ...warning }],
    {
      ...warning,
      reason,
      technicalContext: read ? { date, syncOutcome: read.runtime.consistencyState } : { date },
    }
  );
};

export const executeSyncDailyRecord = async ({
  date,
  read,
}: SyncDailyRecordInput): Promise<ApplicationOutcome<SyncOutcome>> => {
  try {
    if (!isFirestoreEnabled()) {
      return syncWarning(
        date,
        'missing_remote_record',
        'No hay fuente remota disponible para sincronizar este día.',
        'No hay fuente remota disponible para este día.'
      );
    }

    const result = await read(date);
    const { runtime, record } = result;
    if (!runtime.serverConfirmed) {
      return syncWarning(
        date,
        'remote_blocked',
        'La sincronización remota quedó bloqueada; se mantiene la copia local.',
        'La copia local se mantuvo porque la sincronización remota quedó bloqueada.',
        result
      );
    }
    // A confirmed absence leaves both the local copy and its queued writes intact (SAVE-01).
    if (
      runtime.availabilityState === 'confirmed_missing' ||
      runtime.conflictSummary?.kind === 'remote_missing'
    ) {
      const message = 'No se encontró registro remoto para este día.';
      return syncWarning(date, 'missing_remote_record', message, message, result);
    }
    return createApplicationSuccess({ record });
  } catch (error) {
    const failure = {
      userSafeMessage: 'No se pudo completar la sincronización.',
      retryable: true,
      severity: 'error' as const,
      telemetryTags: ['sync', 'failed'],
    };
    return createApplicationFailed<SyncOutcome>(
      {
        record: null,
        conflict: {
          kind: 'sync_failed',
          severity: failure.severity,
          retryStrategy: 'automatic_retry',
          recommendedAction: 'retry_sync',
          runbook: 'docs/RUNBOOK_SYNC_RESILIENCE.md',
        },
      },
      [
        {
          kind: 'unknown',
          message: error instanceof Error ? error.message : failure.userSafeMessage,
          ...failure,
        },
      ],
      { ...failure, reason: 'sync_failed', technicalContext: { date } }
    );
  }
};
