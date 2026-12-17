export type DailyRecordSourceOfTruth = 'local' | 'remote' | 'none';

export type DailyRecordRetryability =
  'not_applicable' | 'automatic_retry' | 'manual_retry' | 'manual_review' | 'blocked';

export type DailyRecordRecoveryAction =
  'none' | 'defer_remote_sync' | 'queue_retry' | 'auto_merge_and_queue' | 'block_and_surface';

export type DailyRecordReadConsistencyState =
  | 'local_only'
  | 'remote_authoritative'
  | 'local_authoritative'
  | 'repaired_local'
  | 'missing'
  | 'unavailable';

export type DailyRecordConflictKind =
  | 'remote_missing'
  | 'remote_unavailable'
  | 'remote_stale'
  | 'local_persistence_failed'
  | 'concurrency'
  | 'regression_blocked'
  | 'version_mismatch'
  | 'validation_blocked'
  | 'hydrated_from_remote'
  | 'repair_applied';

export interface DailyRecordConflictSummary {
  kind: DailyRecordConflictKind;
  sourceOfTruth: DailyRecordSourceOfTruth;
  localTimestamp?: string;
  remoteTimestamp?: string;
  changedPaths?: string[];
  message?: string;
}

export interface DailyRecordConsistencyMetadata {
  consistencyState: DailyRecordReadConsistencyState;
  sourceOfTruth: DailyRecordSourceOfTruth;
  retryability: DailyRecordRetryability;
  recoveryAction: DailyRecordRecoveryAction;
  conflictSummary: DailyRecordConflictSummary | null;
  observabilityTags: string[];
  userSafeMessage?: string;
  repairApplied: boolean;
}

export const toRecordTimestamp = (value: string | undefined): number => {
  if (!value) return 0;
  const millis = Date.parse(value);
  return Number.isFinite(millis) ? millis : 0;
};
