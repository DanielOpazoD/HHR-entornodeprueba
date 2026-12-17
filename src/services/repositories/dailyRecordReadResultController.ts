import { migrateLegacyDataWithReport } from '@/services/repositories/dataMigration';
import {
  createDailyRecordReadResult,
  type DailyRecordReadResult,
} from '@/services/repositories/contracts/dailyRecordQueries';
import type { DailyRecord } from '@/types/domain/dailyRecord';

/** Keep the exact local edit base. Only carryover into another day uses the migrated copy. */
export const createLocalRuntimeReadResult = (
  date: string,
  record: DailyRecord,
  mode: 'stored' | 'previous' | 'retained' = 'stored',
  options: Pick<DailyRecordReadResult, 'serverConfirmed' | 'conflictSummary'> = {
    serverConfirmed: false,
    conflictSummary: null,
  }
): DailyRecordReadResult => {
  const {
    record: migrated,
    compatibilityIntensity,
    appliedRules,
  } = migrateLegacyDataWithReport(record, date);
  const selected = mode === 'previous' ? migrated : record;
  const repairApplied = compatibilityIntensity !== 'none' || appliedRules.length > 0;
  return createDailyRecordReadResult(date, selected, 'indexeddb', {
    serverConfirmed: options.serverConfirmed,
    compatibilityTier: 'local_runtime',
    compatibilityIntensity,
    migrationRulesApplied: appliedRules,
    repairApplied,
    ...(mode === 'retained'
      ? {
          consistencyState: 'local_authoritative',
          retryability: 'automatic_retry',
          recoveryAction: 'defer_remote_sync',
        }
      : { consistencyState: repairApplied ? 'repaired_local' : 'local_only' }),
    conflictSummary:
      options.conflictSummary ??
      (repairApplied
        ? {
            kind: 'repair_applied',
            sourceOfTruth: 'local',
            localTimestamp: selected.lastUpdated,
            remoteTimestamp: undefined,
            changedPaths: undefined,
            message: 'La copia local requirió reparaciones de compatibilidad.',
          }
        : null),
    observabilityTags: ['daily_record', 'read', repairApplied ? 'repair_applied' : 'local_only'],
  });
};

export const createNotFoundDailyRecordReadResult = (
  date: string,
  remoteAvailability: 'missing' | 'not_requested'
): DailyRecordReadResult => {
  const missing = remoteAvailability === 'missing';
  return createDailyRecordReadResult(date, null, 'not_found', {
    retryability: missing ? 'manual_retry' : 'not_applicable',
    recoveryAction: missing ? 'defer_remote_sync' : 'none',
    conflictSummary: missing
      ? {
          kind: 'remote_missing',
          sourceOfTruth: 'none',
          localTimestamp: undefined,
          remoteTimestamp: undefined,
          changedPaths: undefined,
          message: 'No existe registro local ni remoto para ese día.',
        }
      : null,
    observabilityTags: ['daily_record', 'read', 'missing'],
    userSafeMessage: 'No hay registro disponible para este día.',
  });
};
