import type {
  AdmissionEntry,
  ConflictEntry,
  DischargeEntry,
  MoveEntry,
  UpdateEntry,
} from '../contracts/censusImportDiff';
import { isSameDocument, isSameDocumentBeforeLetterRule, normalizeRut } from '@/utils/rutUtils';
import { isVerifiableLegacyOccupant } from './dischargeSubjectIdentity';

interface ReleasedBedPlacementResult {
  admissions: AdmissionEntry[];
  promotedAdmissions: AdmissionEntry[];
  moves: MoveEntry[];
  promotedMoves: MoveEntry[];
  promotedMoveUpdates: UpdateEntry[];
  conflicts: ConflictEntry[];
}

interface PlacementIdentity {
  episodeId?: string;
  run?: string;
}

const identityOf = (conflict: ConflictEntry): PlacementIdentity | null => {
  if (conflict.blockedAdmission) {
    return {
      episodeId:
        conflict.blockedAdmission.source?.encounterId ??
        conflict.blockedAdmission.patient.clinicalEpisodeId,
      run: conflict.blockedAdmission.patient.rut,
    };
  }
  if (conflict.blockedMove) {
    return {
      episodeId: conflict.blockedMove.source.encounterId,
      run: conflict.blockedMove.rut,
    };
  }
  return null;
};

const hasDistinctDischargedOccupant = (
  identity: PlacementIdentity,
  discharges: DischargeEntry[]
): boolean => {
  const episode = String(identity.episodeId ?? '').trim();
  const run = normalizeRut(identity.run);
  let distinct = false;
  for (const discharge of discharges) {
    const dischargeEpisode = String(
      discharge.encounterId ?? discharge.source?.encounterId ?? ''
    ).trim();
    if (episode && dischargeEpisode) {
      if (episode === dischargeEpisode) return false;
    } else {
      const dischargeRun = normalizeRut(discharge.rut);
      if (!run || !dischargeRun) continue;
      // If only one episode is known, require the same manual admission stamp
      // and document that apply can verify. Unknown evidence never frees a bed.
      if (
        (episode || dischargeEpisode) &&
        (!isVerifiableLegacyOccupant(discharge) ||
          normalizeRut(discharge.expectedOccupant?.rut) !== dischargeRun)
      )
        continue;
      if (run === dischargeRun) return false;
    }
    distinct = true;
  }
  return distinct;
};

const isPlacementPatientDischarged = (
  identity: PlacementIdentity,
  discharges: DischargeEntry[]
): boolean => {
  const episode = String(identity.episodeId ?? '').trim();
  const run = normalizeRut(identity.run);
  return discharges.some(discharge => {
    const dischargeEpisode = String(
      discharge.encounterId ?? discharge.source?.encounterId ?? ''
    ).trim();
    if (episode && dischargeEpisode) return episode === dischargeEpisode;
    if (episode || dischargeEpisode) return false;
    return Boolean(run && isSameDocument(discharge.rut, identity.run));
  });
};

/** Promotes one blocked admission or move when an authoritative egreso frees its exact target. */
export const resolveReleasedBedPlacements = (
  admissions: AdmissionEntry[],
  moves: MoveEntry[],
  discharges: DischargeEntry[],
  conflicts: ConflictEntry[],
  isEmptyLocalBed?: (bedId: string) => boolean
): ReleasedBedPlacementResult => {
  const unavailable = new Set([
    ...admissions.map(entry => entry.bedId),
    ...moves.map(entry => entry.toBedId),
  ]);
  const dischargesByBed = new Map<string, DischargeEntry[]>();
  for (const discharge of discharges) {
    const current = dischargesByBed.get(discharge.bedId) ?? [];
    current.push(discharge);
    dischargesByBed.set(discharge.bedId, current);
  }
  const pending = new Map<string, ConflictEntry>();
  const resolved = new Set<ConflictEntry>();
  const released = new Set(moves.map(move => move.fromBedId));
  for (const conflict of conflicts) {
    const { bedId } = conflict;
    const identity = identityOf(conflict);
    // An episode already discharged no longer competes for the destination.
    if (identity && isPlacementPatientDischarged(identity, discharges)) {
      resolved.add(conflict);
      continue;
    }
    if (!bedId || unavailable.has(bedId)) continue;
    const departures = dischargesByBed.get(bedId) ?? [];
    // A review for the departing occupant stays visible without blocking their replacement.
    if (
      !identity &&
      departures.some(
        entry => normalizeRut(entry.rut) && isSameDocumentBeforeLetterRule(entry.rut, conflict.rut)
      )
    )
      continue;
    // An incoming newborn crib waiting for its mother's principal bed must not veto the
    // mother's placement onto the newly released bed; it is attached once the mother promotes.
    if (conflict.scope === 'clinical-crib' && conflict.code === 'unconfirmed-principal-bed') {
      continue;
    }
    const isPromotableCode =
      conflict.code === 'occupied-local-bed' || conflict.code === 'principal-bed-collision';
    // Any other conflict or second claimant vetoes this bed, regardless of order.
    if (!identity || !isPromotableCode || pending.has(bedId)) {
      pending.delete(bedId);
      unavailable.add(bedId);
      continue;
    }
    pending.set(bedId, conflict);
    if (
      (departures.length && hasDistinctDischargedOccupant(identity, departures)) ||
      (conflict.code === 'principal-bed-collision' && isEmptyLocalBed?.(bedId))
    )
      released.add(bedId);
  }

  const resolvedAdmissions = [...admissions];
  const promotedAdmissions: AdmissionEntry[] = [];
  const promotedMoves: MoveEntry[] = [];
  const promotedMoveUpdates: UpdateEntry[] = [];
  let previousCount: number;
  do {
    previousCount = promotedMoves.length;
    for (const [bedId, candidate] of pending) {
      if (!released.has(bedId)) continue;
      if (candidate.blockedAdmission) {
        resolvedAdmissions.push(candidate.blockedAdmission);
        promotedAdmissions.push(candidate.blockedAdmission);
      } else if (candidate.blockedMove) {
        promotedMoves.push(candidate.blockedMove);
        if (candidate.blockedMoveUpdate) promotedMoveUpdates.push(candidate.blockedMoveUpdate);
        released.add(candidate.blockedMove.fromBedId);
      }
      pending.delete(bedId);
      resolved.add(candidate);
    }
  } while (promotedMoves.length !== previousCount);
  return {
    admissions: resolvedAdmissions,
    promotedAdmissions,
    moves: [...moves, ...promotedMoves],
    promotedMoves,
    promotedMoveUpdates,
    conflicts: conflicts.filter(conflict => !resolved.has(conflict)),
  };
};
