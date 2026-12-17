import { withCensusConflicts } from './censusImportDiffFactory';
import type {
  BedOccupancyCollision,
  BedOccupancyCollisionResolution,
  BedOccupancyCollisionCandidate,
  CensusImportDiff,
  ConflictEntry,
} from '../contracts/censusImportDiff';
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

/** Beds already claimed by the structural plan and unavailable as collision destinations. */
const plannedTargets = (diff: CensusImportDiff) => [
  ...diff.admissions.map(a => a.bedId),
  ...diff.moves.map(m => m.toBedId),
];
export const reservedRayenStructuralTargetBedIds = (diff: CensusImportDiff): string[] => [
  ...plannedTargets(diff),
  ...(diff.bedOccupancyCollisions ?? []).map(c => c.bedId),
];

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
  collisions: BedOccupancyCollision[];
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
    collisions: [],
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
  diff.bedOccupancyCollisions = prepared.collisions;
  diff.retainedBedCollisionResolutions = prepared.retainedResolutions;
  return prepared.remaining;
};

interface ReviewedBedChoice {
  resolution: BedOccupancyCollisionResolution;
  bedId: string;
  selected: BedOccupancyCollisionCandidate;
  other: BedOccupancyCollisionCandidate;
  target?: string;
}

// Preview, local reconciliation and commit must agree on who stays and which beds are reserved.
// Reject the entire selection if an episode or destination is claimed twice.
export function reviewedBedChoices(
  diff: CensusImportDiff,
  resolutions = diff.bedOccupancyCollisionResolutions ?? []
): ReviewedBedChoice[] {
  if (!resolutions.length) return [];
  const collisions = new Map(diff.bedOccupancyCollisions?.map(c => [c.id, c]));

  const assigned = new Set(plannedTargets(diff));
  const collisionBeds = new Set<string>(diff.bedOccupancyCollisions?.map(c => c.bedId));
  const episodes = new Set<string>();
  const choices: ReviewedBedChoice[] = [];
  for (const resolution of resolutions) {
    const collision = collisions.get(resolution.collisionId);
    if (!collision || assigned.has(collision.bedId)) return [];
    assigned.add(collision.bedId);
    const {
      bedId,
      candidates: [a, b],
    } = collision;
    const [selected, other] =
      a.clinicalEpisodeId === resolution.selectedEpisodeId ? [a, b] : [b, a];
    if (selected.clinicalEpisodeId !== resolution.selectedEpisodeId) return [];
    for (const patient of [selected, other]) {
      if (!patient.clinicalEpisodeId || episodes.has(patient.clinicalEpisodeId)) return [];
      episodes.add(patient.clinicalEpisodeId);
    }
    const action = resolution.otherDisposition;
    const target = action.kind === 'move' ? action.targetBedId : undefined;
    if (action.kind === 'move') {
      if (
        !target ||
        assigned.has(target) ||
        collisionBeds.has(target) ||
        !collision.availableAlternativeBedIds.includes(target)
      )
        return [];
      assigned.add(target);
    }
    choices.push({ resolution, bedId, selected, other, target });
  }
  return choices;
}

export const resolveBedOccupancyCollisions = (
  diff: CensusImportDiff,
  resolutions: BedOccupancyCollisionResolution[]
): CensusImportDiff => {
  if (!diff.bedOccupancyCollisions?.length) return diff;
  const choices = reviewedBedChoices(diff, resolutions);
  const resolved = new Set(
    choices.flatMap(({ selected, other }) => [selected.clinicalEpisodeId, other.clinicalEpisodeId])
  );
  const conflicts = diff.conflicts.filter(
    c => c.code !== 'cma-physical-bed-collision' || !resolved.has(c.source?.encounterId ?? '')
  );
  return {
    ...withCensusConflicts(diff, conflicts),
    bedOccupancyCollisionResolutions: choices.map(c => c.resolution),
  };
};
