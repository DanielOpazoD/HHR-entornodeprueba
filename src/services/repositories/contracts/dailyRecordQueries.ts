import { DailyRecord } from '@/types/domain/dailyRecord';
import {
  LegacyMigrationRule,
  MigrationCompatibilityIntensity,
} from '@/services/repositories/dataMigrationContracts';
import type {
  DailyRecordConsistencyMetadata,
  DailyRecordReadConsistencyState,
  DailyRecordSourceOfTruth,
} from '@/services/repositories/contracts/dailyRecordConsistency';
import type { DailyRecordQueuedWriteState } from '@/services/storage/syncQueueTypes';

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export type DailyRecordReadSource = 'e2e' | 'demo' | 'indexeddb' | 'firestore' | 'not_found';

export interface DailyRecordReadResult extends DailyRecordConsistencyMetadata {
  publication?: 'superseded';
  serverConfirmed: boolean;
  date: string;
  record: DailyRecord | null;
  source: DailyRecordReadSource;
  compatibilityTier: 'local_runtime' | 'current_firestore' | 'none';
  compatibilityIntensity: MigrationCompatibilityIntensity;
  migrationRulesApplied: LegacyMigrationRule[];
}

export interface LocalDailyRecordReadResult {
  record: DailyRecord | null;
  /** The local record is still represented by an active outbox write for this exact version. */
  hasPendingWrites: boolean;
  /** Some local outbox write for this census date can still reach Firestore. */
  hasPendingWritesForDate: boolean;
  /** Exact outbox state used to block overwriting unresolved failed/conflicted local edits. */
  writeState: DailyRecordQueuedWriteState;
  pendingRayenHistory?: DailyRecord['rayenSyncHistory'];
}

export type DailyRecordQueryAvailabilityState =
  | 'resolved'
  | 'recoverable_local'
  | 'unconfirmed_missing'
  | 'confirmed_missing'
  | 'temporarily_unavailable';

export interface DailyRecordQueryRuntime extends DailyRecordConsistencyMetadata {
  serverConfirmed: boolean;
  baseSource?: DailyRecordSourceOfTruth;
  date: string;
  availabilityState: DailyRecordQueryAvailabilityState;
}

export interface DailyRecordQueryResult {
  record: DailyRecord | null;
  runtime: DailyRecordQueryRuntime;
}

export const assertDailyRecordDate = (
  date: string,
  operation: 'getPreviousDay' | 'getForDate' | 'createDailyRecordReadResult'
): void => {
  if (!ISO_DATE_REGEX.test(date || '')) {
    throw new Error(`[RepositoryContract] Invalid date format for ${operation}: "${date}"`);
  }
};

const resolveDefaultReadConsistencyState = (
  source: DailyRecordReadSource
): DailyRecordReadConsistencyState => {
  switch (source) {
    case 'firestore':
      return 'remote_authoritative';
    case 'indexeddb':
    case 'e2e':
    case 'demo':
      return 'local_only';
    case 'not_found':
    default:
      return 'missing';
  }
};

export const createDailyRecordReadResult = (
  date: string,
  record: DailyRecord | null,
  source: DailyRecordReadSource,
  options: Partial<Omit<DailyRecordReadResult, 'record' | 'date' | 'source'>> = {}
): DailyRecordReadResult => {
  assertDailyRecordDate(date, 'createDailyRecordReadResult');
  if (record && record.date !== date) {
    throw new Error(
      `[RepositoryContract] Read result date mismatch. Expected ${date} but received ${record.date}`
    );
  }

  return {
    date,
    record,
    source,
    ...(options.publication ? { publication: options.publication } : {}),
    serverConfirmed: options.serverConfirmed ?? false,
    compatibilityTier: options.compatibilityTier || 'none',
    compatibilityIntensity: options.compatibilityIntensity || 'none',
    migrationRulesApplied: options.migrationRulesApplied || [],
    consistencyState: options.consistencyState || resolveDefaultReadConsistencyState(source),
    sourceOfTruth:
      options.sourceOfTruth || (source === 'firestore' ? 'remote' : record ? 'local' : 'none'),
    retryability: options.retryability || 'not_applicable',
    recoveryAction: options.recoveryAction || 'none',
    conflictSummary: options.conflictSummary || null,
    observabilityTags: options.observabilityTags || ['daily_record', 'read'],
    userSafeMessage: options.userSafeMessage,
    repairApplied: options.repairApplied || false,
  };
};

/** The day could not be read: neither a copy nor proof that it is absent (SAVE-01). */
export const createUnavailableDailyRecordReadResult = (date: string): DailyRecordReadResult =>
  createDailyRecordReadResult(date, null, 'not_found', {
    consistencyState: 'unavailable',
    sourceOfTruth: 'none',
    retryability: 'automatic_retry',
    recoveryAction: 'defer_remote_sync',
  });

export const createDailyRecordQueryResult = (
  record: DailyRecord | null,
  runtime: DailyRecordQueryRuntime
): DailyRecordQueryResult => ({
  record,
  runtime: {
    ...runtime,
    serverConfirmed: runtime.serverConfirmed ?? false,
    conflictSummary: runtime.conflictSummary || null,
    observabilityTags: Array.from(new Set(runtime.observabilityTags)),
    repairApplied: runtime.repairApplied || false,
  },
});
