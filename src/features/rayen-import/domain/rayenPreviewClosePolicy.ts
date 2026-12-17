import type { PatientData } from '@/types/domain/patient';
import type { CensusImportDiff, UpdateEntry } from '../contracts/censusImportDiff';
import type { ApplyResult } from './applyCensusImportDiff';

// A newborn placed in or removed from a crib is represented as an update to the parent.
export const cribMovement = (entry: UpdateEntry) => {
  const change = entry.changes.find(item => item.field === 'clinicalCrib');
  if (!change) return;
  const before = change.from as PatientData | undefined;
  const after = change.to as PatientData | undefined;
  if (
    Boolean(before?.patientName?.trim()) !== Boolean(after?.patientName?.trim()) ||
    (before?.clinicalEpisodeId &&
      after?.clinicalEpisodeId &&
      before.clinicalEpisodeId !== after.clinicalEpisodeId)
  ) {
    return {
      bedId: entry.bedId,
      patientName: after?.patientName?.trim() || before?.patientName || '',
      removed: !after?.patientName?.trim(),
    };
  }
  return undefined;
};

export const hasApplicableCensusChanges = (diff: CensusImportDiff | null): boolean =>
  Boolean(
    diff &&
    diff.admissions.length +
      diff.updates.length +
      diff.moves.length +
      diff.discharges.length +
      (diff.previousDayAdmissionCandidates?.length ?? 0) +
      (diff.previousDayEdits?.length ?? 0) +
      (diff.reportEgresos?.length ?? 0) +
      (diff.clinicalCribDischargeRepairs?.length ?? 0) >
      0
  );

/** Closing an already-applied or conflict-only review must not cancel its detached clinical fill. */
export const shouldPreservePostImportFlow = (
  diff: CensusImportDiff | null,
  result: ApplyResult | null
): boolean => Boolean(result) || Boolean(diff && !hasApplicableCensusChanges(diff));
