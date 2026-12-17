import { arePatchValuesDeepEqual } from '@/utils/patchValueEquality';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import { flattenPlainObject as flattenObject } from '@/utils/objectFlatten';
import { isRayenOwnedClinicalField } from '@/types/domain/rayenClinicalFields';
import { applyPatches } from '@/utils/patchUtils';
import { hasSameEpisodeAtPath } from '@/services/repositories/explicitLocalCensusPatchPolicy';
import { toRecordTimestamp } from '@/services/repositories/contracts/dailyRecordConsistency';

const isProjectionOnlyPath = (path: string): boolean => {
  const segments = path.split('.');
  return (
    path === 'lastUpdated' ||
    path === 'dateTimestamp' ||
    segments[0] === 'meta' ||
    segments.some(isRayenOwnedClinicalField)
  );
};

export const rebaseLocalProjectionOntoNewerRecord = (
  confirmedRecord: DailyRecord,
  localProjectionRecord: DailyRecord,
  newerRecord: DailyRecord
): DailyRecord => {
  const confirmed = flattenObject(confirmedRecord);
  const projection = flattenObject(localProjectionRecord);
  const paths = new Set([...Object.keys(confirmed), ...Object.keys(projection)]);
  const projectionPatch: DailyRecordPatch = {};
  for (const path of paths) {
    if (confirmed[path] === projection[path] || isProjectionOnlyPath(path)) continue;
    if (
      hasSameEpisodeAtPath(path, confirmedRecord, newerRecord) &&
      !arePatchValuesDeepEqual(confirmed[path], projection[path])
    ) {
      projectionPatch[path] = projection[path];
    }
  }
  return applyPatches(newerRecord, projectionPatch);
};

export const shouldRollbackOptimisticDailyRecord = (
  cachedRecord: DailyRecord | null | undefined,
  optimisticRecord: DailyRecord | null | undefined
): boolean =>
  !cachedRecord ||
  cachedRecord === optimisticRecord ||
  cachedRecord.lastUpdated === optimisticRecord?.lastUpdated;

export const shouldPublishAuthoritativeConflictRecord = (
  cachedRecord: DailyRecord | null | undefined,
  optimisticRecord: DailyRecord | null | undefined,
  authoritativeRecord: DailyRecord
): boolean =>
  shouldRollbackOptimisticDailyRecord(cachedRecord, optimisticRecord) ||
  toRecordTimestamp(cachedRecord?.lastUpdated) <=
    toRecordTimestamp(authoritativeRecord.lastUpdated);
