import type { DailyRecord } from '@/types/domain/dailyRecord';
import Dexie from 'dexie';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import { normalizeDailyRecordInvariants } from '@/utils/recordInvariants';
import {
  listMovementRepairsWorthReviewing,
  normalizeMovementBedConsistency,
} from '@/services/repositories/clinicalMovementBedConsistencyPolicy';
import { validateAndSalvageRecord } from '@/services/repositories/helpers/validationHelper';
import { applyPatches } from '@/utils/patchUtils';
import { logError } from '@/services/utils/errorService';
import { isClinicalEventsOnlyDailyRecordPatch } from '@/services/repositories/dailyRecordClinicalDomainService';
import {
  ensureDailyRecordDateTimestamp,
  touchDailyRecordLastUpdated,
} from '@/services/repositories/dailyRecordMetadataDomainService';
import { assertAdmissionDatePersistencePolicy } from '@/services/repositories/dailyRecordAdmissionDateWritePolicy';
import { buildInvariantRepairReviewContext } from '@/services/repositories/invariantRepairReviewContext';
import { buildDailyRecordClinicalEpisodeIdPatches } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { mergeRayenSyncHistory } from '@/services/repositories/conflictResolutionPolicy';

export const preparePatchedRecordPersistence = (
  current: DailyRecord,
  date: string,
  patch: DailyRecordPatch
): { record: DailyRecord; mergedPatches: DailyRecordPatch } => {
  const inputPatch: DailyRecordPatch =
    patch.rayenSyncHistory === undefined
      ? patch
      : {
          ...patch,
          rayenSyncHistory: mergeRayenSyncHistory(current.rayenSyncHistory, patch.rayenSyncHistory),
        };
  let updated = applyPatches(current, inputPatch);
  assertAdmissionDatePersistencePolicy(date, updated, current, {
    changedPaths: Object.keys(inputPatch),
  });
  const mergedPatches: DailyRecordPatch = { ...inputPatch };
  ensureDailyRecordDateTimestamp(updated);

  if (updated.dateTimestamp != null) {
    mergedPatches.dateTimestamp = updated.dateTimestamp;
  }

  if (!isClinicalEventsOnlyDailyRecordPatch(mergedPatches)) {
    const episodePatches = buildDailyRecordClinicalEpisodeIdPatches(updated);
    if (Object.keys(episodePatches).length > 0) {
      Object.assign(mergedPatches, episodePatches);
      updated = applyPatches(current, mergedPatches);
    }

    const normalized = normalizeDailyRecordInvariants(updated);
    const movementConsistency = normalizeMovementBedConsistency(normalized.record);
    const repairPaths = Object.keys(normalized.patches);
    if (repairPaths.length > 0 || Object.keys(movementConsistency.patches).length > 0) {
      // Replay from the original base to preserve the order of overlapping bed and field paths.
      Object.assign(mergedPatches, normalized.patches, movementConsistency.patches);
      updated = applyPatches(current, mergedPatches);
      repairPaths.push(...listMovementRepairsWorthReviewing(movementConsistency.patches, current));
    }

    if (repairPaths.length > 0) {
      // Diagnostics use errorLogs, outside the outbox's dailyRecords/syncQueue transaction.
      Dexie.ignoreTransaction(() =>
        logError(
          'Invariant repair applied on updatePartial',
          undefined,
          buildInvariantRepairReviewContext({
            date,
            operation: 'updatePartial',
            repairPaths,
            touchedPaths: Object.keys(inputPatch),
          })
        )
      );
    }
  }

  touchDailyRecordLastUpdated(updated);

  const validatedRecord = validateAndSalvageRecord(updated, date);

  return {
    record: validatedRecord,
    mergedPatches,
  };
};
