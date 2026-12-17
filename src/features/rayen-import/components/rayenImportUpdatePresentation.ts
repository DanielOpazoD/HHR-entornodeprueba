import { cribMovement } from '../domain/rayenPreviewClosePolicy';
import type {
  CensusImportDiff,
  UpdateEntry,
  BedOccupancyCollision,
  BedOccupancyCollisionResolution,
} from '../contracts/censusImportDiff';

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
