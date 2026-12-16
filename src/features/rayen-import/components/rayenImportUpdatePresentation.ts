import type { PatientData } from '@/types/domain/patient';
import type {
  CensusImportDiff,
  UpdateEntry,
  BedOccupancyCollision,
  BedOccupancyCollisionResolution,
} from '../contracts/censusImportDiff';

/** An attached newborn may arrive as a change to the mother's bed, not a standalone admission. */
export const summarizePatientUpdates = (updates: readonly UpdateEntry[]) => {
  const cribPlacements: { bedId: string; patientName: string }[] = [];
  let count = 0;
  for (const entry of updates) {
    const crib = entry.changes.find(change => change.field === 'clinicalCrib');
    const before = crib?.from as PatientData | undefined;
    const after = crib?.to as PatientData | undefined;
    if (
      after?.patientName?.trim() &&
      (!before?.patientName?.trim() ||
        (before.clinicalEpisodeId &&
          after.clinicalEpisodeId &&
          before.clinicalEpisodeId !== after.clinicalEpisodeId))
    ) {
      cribPlacements.push({ bedId: entry.bedId, patientName: after.patientName });
    } else {
      count++;
    }
  }
  return { count, cribPlacements };
};

// Count the same items in the button, status line and review. Conflicts and
// previous-day decisions keep their own handling and never inflate this total.
export const countReviewChanges = (diff: CensusImportDiff | null): number => {
  if (!diff) return 0;
  const { admissions, updates, moves, discharges, pendingAdministrativeDischarges } = diff.summary;
  return (
    admissions +
    updates +
    moves +
    discharges +
    (pendingAdministrativeDischarges ?? diff.pendingAdministrativeDischarges.length) +
    (diff.reportEgresos?.length ?? 0) +
    (diff.clinicalCribDischargeRepairs?.length ?? 0)
  );
};

export interface CollisionDraft {
  selectedEpisodeId: string;
  action: '' | 'discharge' | 'transfer' | 'remove' | 'move';
  targetBedId: string;
}

export const resolveCollisionDrafts = (
  collisions: BedOccupancyCollision[],
  drafts: Record<string, CollisionDraft>
): BedOccupancyCollisionResolution[] =>
  collisions.flatMap(collision => {
    const draft = drafts[collision.id];
    if (!draft?.selectedEpisodeId || !draft.action) return [];
    if (draft.action === 'move' && !draft.targetBedId) return [];
    return [
      {
        collisionId: collision.id,
        selectedEpisodeId: draft.selectedEpisodeId,
        otherDisposition:
          draft.action === 'move'
            ? { kind: 'move' as const, targetBedId: draft.targetBedId }
            : { kind: draft.action },
      },
    ];
  });
