import { BEDS } from '@/constants/beds';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordCudyrState } from '@/types/domain/dailyRecordSlices';
import { isCudyrBedPatientEligible } from './cudyrEligibility';
import { CUDYR_SCORE_FIELDS, isCudyrScoreComplete } from './cudyrScoreCompletion';
import { resolveValidImportedCudyrCategory } from '@/domain/evaluationScales/importedCudyr';

export { CUDYR_SCORE_FIELDS, isCudyrScoreComplete };

export interface CudyrRecordCompletion {
  eligibleCount: number;
  completedCount: number;
  isComplete: boolean;
}

export const hasValidCudyrSaveAttribution = (
  record: DailyRecord,
  options: { allowShiftDateNormalization?: boolean } = {}
): boolean =>
  (record.cudyrShiftDate === record.date || options.allowShiftDateNormalization === true) &&
  Boolean(record.cudyrUpdatedBy?.trim()) &&
  Boolean(record.cudyrUpdatedById?.trim()) &&
  Boolean(record.cudyrUpdatedAt && !Number.isNaN(Date.parse(record.cudyrUpdatedAt)));

export const resolveCudyrRecordCompletion = (
  record: DailyRecordCudyrState
): CudyrRecordCompletion => {
  let eligibleCount = 0;
  let completedCount = 0;
  const activeExtraBeds = new Set(record.activeExtraBeds || []);

  const countPatient = (
    bedId: string,
    patient: (typeof record.beds)[string] | undefined,
    isClinicalCrib = false
  ) => {
    if (!patient || !isCudyrBedPatientEligible(record.date, patient, { bedId, isClinicalCrib })) {
      return;
    }
    eligibleCount += 1;
    if (
      isCudyrScoreComplete(patient.cudyr) ||
      Boolean(resolveValidImportedCudyrCategory(patient.evaluationScores?.cudyr, record.date))
    ) {
      completedCount += 1;
    }
  };

  BEDS.forEach(bed => {
    if (bed.isExtra && !activeExtraBeds.has(bed.id)) return;
    const patient = record.beds[bed.id];
    countPatient(bed.id, patient);
    countPatient(bed.id, patient?.clinicalCrib, true);
  });

  return {
    eligibleCount,
    completedCount,
    isComplete: eligibleCount > 0 && completedCount === eligibleCount,
  };
};

/**
 * Promotes a complete CUDYR to its persisted closed state. This is deliberately
 * derived from the merged record, not from a client-provided completion flag, so
 * disjoint writes from concurrent tabs can still close the same night correctly.
 */
export const finalizeCudyrCompletion = (
  record: DailyRecord,
  options: { normalizeIntroducedLock?: boolean } = {}
): DailyRecord => {
  if (
    (record.cudyrLocked && !options.normalizeIntroducedLock) ||
    !resolveCudyrRecordCompletion(record).isComplete ||
    !hasValidCudyrSaveAttribution(record, {
      allowShiftDateNormalization: options.normalizeIntroducedLock,
    })
  ) {
    return record;
  }

  const completedAt = options.normalizeIntroducedLock
    ? record.cudyrUpdatedAt
    : record.cudyrCompletedAt || record.cudyrUpdatedAt;
  const completedBy = options.normalizeIntroducedLock
    ? record.cudyrUpdatedBy
    : record.cudyrCompletedBy || record.cudyrUpdatedBy;
  const lockedBy = options.normalizeIntroducedLock
    ? record.cudyrUpdatedById
    : record.cudyrLockedBy || record.cudyrUpdatedById;

  return {
    ...record,
    cudyrLocked: true,
    cudyrShiftDate: record.date,
    ...(completedAt
      ? {
          cudyrLockedAt: options.normalizeIntroducedLock
            ? completedAt
            : record.cudyrLockedAt || completedAt,
          cudyrCompletedAt: completedAt,
        }
      : {}),
    ...(completedBy ? { cudyrCompletedBy: completedBy } : {}),
    ...(lockedBy ? { cudyrLockedBy: lockedBy } : {}),
  };
};
