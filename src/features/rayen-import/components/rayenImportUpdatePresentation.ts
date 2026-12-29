import { cribMovement } from '../domain/rayenPreviewClosePolicy';
import type { CensusImportDiff, UpdateEntry } from '../contracts/censusImportDiff';

/** An attached newborn may arrive as a change to the mother's bed, not a standalone admission. */
export const summarizePatientUpdates = (updates: readonly UpdateEntry[]) => {
  const cribPlacements = updates.flatMap(entry => cribMovement(entry) ?? []);
  return { count: updates.length - cribPlacements.length, cribPlacements };
};

// Count the same items in the button, status line and review. Conflicts and
// previous-day decisions keep their own handling and never inflate this total.
export const countReviewChanges = (diff: CensusImportDiff | null): number => {
  if (!diff) return 0;
  const { admissions, moves, discharges, pendingAdministrativeDischarges } = diff.summary;
  return (
    admissions +
    (diff.updates?.filter(cribMovement).length ?? 0) +
    moves +
    discharges +
    (pendingAdministrativeDischarges ?? diff.pendingAdministrativeDischarges.length) +
    (diff.reportEgresos?.length ?? 0) +
    (diff.clinicalCribDischargeRepairs?.length ?? 0) +
    (diff.maternalDischargeReviews?.length ?? 0)
  );
};
