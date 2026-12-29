import type { CensusImportDiff, ConflictEntry } from '../contracts/censusImportDiff';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { RayenBedCollisionResolutionReceipt } from '@/types/domain/rayenSync';
import type { RayenEncounter } from '../contracts/rayenSnapshot';
import type { MappedPatient } from '../mapping/rayenToPatientData';

export interface ActivePrincipalPlacement {
  encounter: RayenEncounter;
  mapped: MappedPatient;
}

interface CollisionPreparationOptions {
  current: DailyRecord;
  placements: ActivePrincipalPlacement[];
  findCurrent: (encounter: RayenEncounter) => { bedId: string } | undefined;
  diff: CensusImportDiff;
}

/** Conflicting destinations of one episode are not two patients or evidence of a move. */
const uniqueEpisodePlacements = (
  placements: ActivePrincipalPlacement[]
): {
  remaining: ActivePrincipalPlacement[];
  conflicts: ConflictEntry[];
} => {
  const byEpisode = new Map<string, [ActivePrincipalPlacement, ...ActivePrincipalPlacement[]]>();
  for (const item of placements) {
    const id = item.encounter.encounterId;
    const existing = byEpisode.get(id);
    if (existing) existing.push(item);
    else byEpisode.set(id, [item]);
  }
  const remaining: ActivePrincipalPlacement[] = [];
  const conflicts: ConflictEntry[] = [];
  for (const aliases of byEpisode.values()) {
    if (aliases.length === 1) {
      remaining.push(aliases[0]);
      continue;
    }
    const medical = aliases.find(item => !item.mapped.isCma);
    if (
      medical &&
      aliases.every(item => item.mapped.bedId?.replace(/^CMA_/, '') === medical.mapped.bedId)
    ) {
      remaining.push(medical);
      continue;
    }
    if (aliases.every(item => item.mapped.bedId === aliases[0].mapped.bedId)) {
      remaining.push(aliases[0]);
      continue;
    }
    const first = aliases[0];
    conflicts.push({
      bedId: null,
      patientName: first.mapped.patient.patientName,
      source: first.encounter,
      code: 'principal-bed-collision',
      reason:
        'Eloísa informa ubicaciones distintas para el mismo episodio; confirma su ubicación antes de sincronizarlo.',
    });
  }
  return { remaining, conflicts };
};

/** Keeps source assignments distinct and preserves the audit guard of older manual choices. */
export const extractEquivalentBedSourceCollisions = (
  current: DailyRecord,
  placements: ActivePrincipalPlacement[],
  findCurrent: (encounter: RayenEncounter) => { bedId: string } | undefined
): {
  remaining: ActivePrincipalPlacement[];
  retainedResolutions: RayenBedCollisionResolutionReceipt[];
  conflicts: ConflictEntry[];
} => {
  const unique = uniqueEpisodePlacements(placements);
  placements = unique.remaining;
  const retainedResolutions: RayenBedCollisionResolutionReceipt[] = [];
  // Keep the stale-discharge protection of an earlier manual decision while its exact
  // selected episode is still active. Its former forced bed/removal is not replayed.
  for (const receipt of current.rayenBedCollisionResolutions ?? []) {
    const selected = placements.find(
      item => item.encounter.encounterId === receipt.selectedEpisodeId
    );
    const other = placements.find(item => item.encounter.encounterId === receipt.otherEpisodeId);
    if (
      selected &&
      other &&
      findCurrent(selected.encounter) &&
      selected.mapped.bedId !== other.mapped.bedId &&
      selected.mapped.bedId?.replace(/^CMA_/, '') === other.mapped.bedId?.replace(/^CMA_/, '')
    ) {
      retainedResolutions.push(receipt);
    }
  }
  return {
    remaining: placements,
    retainedResolutions,
    conflicts: unique.conflicts,
  };
};

export const prepareEquivalentBedSourceCollisions = ({
  current,
  placements,
  findCurrent,
  diff,
}: CollisionPreparationOptions): ActivePrincipalPlacement[] => {
  const prepared = extractEquivalentBedSourceCollisions(current, placements, findCurrent);
  diff.conflicts.push(...prepared.conflicts);
  diff.retainedBedCollisionResolutions = prepared.retainedResolutions;
  return prepared.remaining;
};
