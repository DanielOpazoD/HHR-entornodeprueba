import {
  isFreeReviewBed,
  isOccupiedCensusPatient as isOccupied,
} from './censusReconciliationPredicates';
import type { PatientData } from '@/types/domain/patient';

import type { DischargeData, TransferData } from '@/types/domain/movements';
import type { RayenBedCollisionResolutionReceipt } from '@/types/domain/rayenSync';
import { normalizeRut, isSameDocument } from '@/utils/rutUtils';
import { normalizePatientUpcForBed } from '@/shared/census/upcBedPolicy';
import type {
  BedOccupancyCollisionCandidate,
  CensusImportDiff,
  DischargeEntry,
} from '../contracts/censusImportDiff';
import { reviewedBedChoices } from './bedOccupancyCollisionPolicy';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { diffSyncablePatientFields, applyReviewedPatientChanges } from './patientSyncPolicy';
import { matchesDischargeSubject } from './dischargeSubjectIdentity';

interface EpisodeInBed {
  bedId: string;
  patient: PatientData;
}

interface CollisionApplyOptions {
  diff: CensusImportDiff;
  retained: ReadonlySet<string>;
  nextBeds: Record<string, PatientData>;
  discharges: DischargeData[];
  transfers: TransferData[];
  buildDischarge: (patient: PatientData, entry: DischargeEntry) => DischargeData;
  buildTransfer: (patient: PatientData, entry: DischargeEntry) => TransferData;
}

interface CollisionApplyResult {
  applied: { admissions: number; updates: number; moves: number; discharges: number };
  skipped: { kind: 'bed-collision'; bedId: string; reason: string }[];
  resolutionReceipts: RayenBedCollisionResolutionReceipt[];
  consumedDischarges: Set<DischargeEntry>;
}

const matchesLegacyAdmission = (
  candidate: BedOccupancyCollisionCandidate,
  rut?: string,
  day?: string,
  time?: string
) =>
  !!(
    day?.trim() &&
    time?.trim() &&
    normalizeRut(rut) &&
    isSameDocument(rut, candidate.patient.rut || candidate.source.run) &&
    candidate.patient.admissionDate?.trim() === day.trim() &&
    candidate.patient.admissionTime?.trim() === time.trim()
  );

// A repeated episode, including a crib, cannot identify a unique source bed.
function candidateLookup(beds: DailyRecord['beds']) {
  const episodes = new Map<string, EpisodeInBed | null>();
  for (const [bedId, patient] of Object.entries(beds)) {
    const episode = patient.clinicalEpisodeId?.trim();
    const crib = patient.clinicalCrib?.clinicalEpisodeId?.trim();
    if (crib) episodes.set(crib, null);
    if (episode)
      episodes.set(
        episode,
        episodes.has(episode) || !isOccupied(patient) ? null : { bedId, patient }
      );
  }
  return (candidate: BedOccupancyCollisionCandidate) => {
    const match = episodes.get(candidate.clinicalEpisodeId);
    if (match !== undefined) return match;
    const bedId = candidate.currentBedId;
    if (!bedId) return undefined;
    const patient = beds[bedId];
    return isOccupied(patient) &&
      !patient.clinicalEpisodeId?.trim() &&
      matchesLegacyAdmission(candidate, patient.rut, patient.admissionDate, patient.admissionTime)
      ? { bedId, patient }
      : undefined;
  };
}

const movementEntry = (
  bedId: string,
  patient: PatientData,
  kind: DischargeEntry['kind']
): DischargeEntry => ({
  bedId,
  rut: patient.rut,
  patientName: patient.patientName,
  kind,
  status: 'Vivo',
  reason: 'manual-bed-collision-resolution',
  encounterId: patient.clinicalEpisodeId,
});

// No changes are applied until every destination is available on this revision.
export const applyBedOccupancyCollisionResolutions = ({
  diff,
  retained,
  nextBeds,
  discharges,
  transfers,
  buildDischarge,
  buildTransfer,
}: CollisionApplyOptions): CollisionApplyResult => {
  const applied = { admissions: 0, updates: 0, moves: 0, discharges: 0 };
  const resolutionReceipts: RayenBedCollisionResolutionReceipt[] = [];
  const result: CollisionApplyResult = {
    applied,
    resolutionReceipts,
    consumedDischarges: new Set(),
    skipped: [],
  };
  const reviewed = diff.bedOccupancyCollisionResolutions ?? [];
  if (!reviewed.length) return result;
  const choices = reviewedBedChoices(diff);
  const reject = () => {
    result.skipped = reviewed.map(r => ({
      kind: 'bed-collision',
      bedId: diff.bedOccupancyCollisions?.find(c => c.id === r.collisionId)?.bedId ?? '—',
      reason: 'La distribución revisada ya no está disponible. Vuelve a revisarla.',
    }));
    return result;
  };
  if (choices.length !== reviewed.length) return reject();
  const superseded = new Set<DischargeEntry>();
  // A confirmed choice supersedes older discharge evidence for either candidate.
  const candidates = choices.flatMap(c => [c.selected, c.other]);
  for (const entry of diff.discharges) {
    const expected = entry.expectedOccupant;
    const episode = (
      entry.encounterId ??
      entry.source?.encounterId ??
      expected?.clinicalEpisodeId
    )?.trim();
    if (
      candidates.some(c =>
        episode
          ? c.clinicalEpisodeId === episode
          : matchesLegacyAdmission(
              c,
              expected?.rut ?? entry.rut,
              expected?.admissionDate,
              expected?.admissionTime
            )
      )
    )
      superseded.add(entry);
  }
  const findCandidate = candidateLookup(nextBeds);
  const plans = choices.map(choice => ({
    ...choice,
    winner: findCandidate(choice.selected),
    peer: findCandidate(choice.other),
  }));
  const origins = new Set<string>();
  const unavailable = plans.some(({ bedId, target, winner, peer }) => {
    for (const match of [winner, peer]) {
      if (match === null) return true;
      if (!match) continue;
      if (origins.has(match.bedId)) return true;
      origins.add(match.bedId);
    }
    for (const id of target ? [bedId, target] : [bedId]) {
      const patient = nextBeds[id];
      if (!patient || isFreeReviewBed(patient) || id === winner?.bedId || id === peer?.bedId)
        continue;
      if (
        !isOccupied(patient) ||
        origins.has(id) ||
        (patient.clinicalEpisodeId && retained.has(patient.clinicalEpisodeId))
      )
        return true;
      // Independent departures keep their original writer, day, provenance and kind.
      if (
        !diff.discharges.some(
          d => d.bedId === id && !superseded.has(d) && matchesDischargeSubject(patient, d)
        )
      )
        return true;
      origins.add(id);
    }
    return false;
  });
  if (unavailable) return reject();
  result.consumedDischarges = superseded;
  const place = (
    candidate: BedOccupancyCollisionCandidate,
    existing: EpisodeInBed | undefined,
    destination?: string
  ) => {
    const changes = existing ? diffSyncablePatientFields(existing.patient, candidate.patient) : [];
    const merged = existing
      ? applyReviewedPatientChanges(existing.patient, candidate.patient, changes)
      : candidate.patient;
    const patient = { ...merged, clinicalEpisodeId: candidate.clinicalEpisodeId };

    if (destination) {
      nextBeds[destination] = normalizePatientUpcForBed(
        { ...patient, bedId: existing?.bedId ?? patient.bedId },
        destination
      );
      if (!existing) applied.admissions++;
      else if (existing.bedId !== destination) applied.moves++;
      else if (changes.length) applied.updates++;
    }
    return patient;
  };
  for (const { bedId, target, selected, other, winner, peer, resolution } of plans) {
    // Clear both origins first so a swap cannot erase the first placement.
    if (winner) delete nextBeds[winner.bedId];
    if (peer) delete nextBeds[peer.bedId];
    place(selected, winner ?? undefined, bedId);
    const patient = place(other, peer ?? undefined, target);
    const { otherDisposition } = resolution;
    const from = peer?.bedId ?? bedId;
    if (otherDisposition.kind === 'discharge') {
      discharges.push(buildDischarge(patient, movementEntry(from, patient, 'alta')));
      applied.discharges++;
    } else if (otherDisposition.kind === 'transfer') {
      transfers.push(buildTransfer(patient, movementEntry(from, patient, 'traslado')));
      applied.discharges++;
    }
    resolutionReceipts.push({
      id: resolution.collisionId,
      selectedEpisodeId: selected.clinicalEpisodeId,
      otherEpisodeId: other.clinicalEpisodeId,
      otherDisposition,
    });
  }
  return result;
};
