import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { RayenCensusSnapshot, RayenEncounter } from '../contracts/rayenSnapshot';
import { mapRayenBed } from '../mapping/bedMapping';
import { isOccupiedCensusPatient as isOccupied } from './censusReconciliationPredicates';

export const buildActiveBedEvidence = (snapshot: RayenCensusSnapshot) => {
  const snapshotEpisodeIds = new Set(
    snapshot.encounters.map(encounter => String(encounter.encounterId ?? '').trim()).filter(Boolean)
  );
  const activeBedByEpisode = new Map(
    (snapshot.activeBedAssignments ?? []).map(assignment => [
      assignment.encounterId,
      assignment.bedId,
    ])
  );
  return { snapshotEpisodeIds, activeBedByEpisode };
};

/** Gestión de Camas supplements Ficha only for an exact episode absent from Ficha. */
export const activeBedPlacements = (
  current: DailyRecord,
  snapshotEpisodeIds: ReadonlySet<string>,
  activeBedByEpisode: ReadonlyMap<string, string>
) => {
  if (!activeBedByEpisode.size) return [];
  return Object.entries(current.beds).flatMap(([sourceBedId, patient]) => {
    const episodeId = patient.clinicalEpisodeId?.trim();
    if (!isOccupied(patient) || !episodeId || snapshotEpisodeIds.has(episodeId)) return [];
    const assignedBed = activeBedByEpisode.get(episodeId);
    const targetBedId = assignedBed ? mapRayenBed({ bed: assignedBed }).bedId : null;
    if (!targetBedId) return [];
    const source: RayenEncounter = {
      encounterId: episodeId,
      run: patient.rut,
      firstGivenName: patient.firstName || patient.patientName,
      firstFamilyName: patient.lastName || '',
      room: targetBedId,
      bed: targetBedId,
    };
    return [{ sourceBedId, targetBedId, patient, source }];
  });
};
