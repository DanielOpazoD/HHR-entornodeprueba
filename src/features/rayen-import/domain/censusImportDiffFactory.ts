import type { CensusImportDiff } from '../contracts/censusImportDiff';

// Some captures only carry details for part of the reported conflicts.
export const countStructuralConflicts = (diff?: CensusImportDiff | null) =>
  diff ? Math.max(diff.conflicts.length, diff.summary.conflicts) : 0;

export const withCensusConflicts = (
  diff: CensusImportDiff,
  conflicts: CensusImportDiff['conflicts']
): CensusImportDiff => ({
  ...diff,
  conflicts,
  summary: { ...diff.summary, conflicts: conflicts.length },
});

// Only full plans can derive all movement counts from their entries.
export const withCensusSummary = (
  diff: CensusImportDiff,
  unchanged = diff.unchangedCount
): CensusImportDiff => ({
  ...diff,
  summary: {
    ...diff.summary,
    admissions: diff.admissions.length,
    updates: diff.updates.length,
    moves: diff.moves.length,
    discharges: diff.discharges.length,
    pendingAdministrativeDischarges: diff.pendingAdministrativeDischarges.length,
    conflicts: diff.conflicts.length,
    unchanged,
  },
});

export const createEmptyCensusImportDiff = (snapshotComplete: boolean): CensusImportDiff => ({
  admissions: [],
  updates: [],
  moves: [],
  discharges: [],
  pendingAdministrativeDischarges: [],
  conflicts: [],
  snapshotComplete,
  unchangedCount: 0,
  summary: {
    admissions: 0,
    updates: 0,
    moves: 0,
    discharges: 0,
    pendingAdministrativeDischarges: 0,
    conflicts: 0,
    unchanged: 0,
  },
});
