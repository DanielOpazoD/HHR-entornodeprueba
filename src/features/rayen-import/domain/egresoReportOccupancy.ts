import { isOccupiedCensusPatient as isOccupied } from './censusReconciliationPredicates';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { CensusImportDiff } from '../contracts/censusImportDiff';
import {
  documentKeyBeforeLetterRule,
  isSameDocumentBeforeLetterRule,
  normalizeRut,
} from '@/utils/rutUtils';
import { recordedOutcomeEpisodeId, recordedOutcomes } from './censusDischargeHistory';

export interface OccupiedBedEvidence {
  bedId: string;
  patientName: string;
  rut?: string;
  clinicalEpisodeId?: string;
  admissionDate?: string;
  admissionTime?: string;
  location?: string;
}

export interface OccupiedClinicalCrib {
  parentBedId: string;
  parent: DailyRecord['beds'][string];
  patient: DailyRecord['beds'][string];
}

/** The principal bed a document ends in under this plan: its move, admission or current bed. */
export const indexPrincipalBeds =
  (diff: CensusImportDiff, occupied: ReadonlyMap<string, OccupiedBedEvidence>) =>
  (document: string): string | undefined => {
    const sameDocument = (rut?: string) => isSameDocumentBeforeLetterRule(rut, document);
    return (
      diff.moves.findLast(entry => sameDocument(entry.rut))?.toBedId ??
      diff.admissions.findLast(entry => sameDocument(entry.patient.rut))?.bedId ??
      (normalizeRut(document)
        ? [...occupied.values()].findLast(current => sameDocument(current.rut))?.bedId
        : undefined)
    );
  };

export const hasRecordedDifferentEpisode = (
  record: DailyRecord,
  run: string,
  activeEpisode: string
): boolean => {
  return (
    Boolean(activeEpisode) &&
    recordedOutcomes(record).some(
      movement =>
        isSameDocumentBeforeLetterRule(movement.rut, run) &&
        Boolean(movement.clinicalEpisodeId) &&
        movement.clinicalEpisodeId !== activeEpisode
    )
  );
};

export const hasRecordedMovement = (
  record: DailyRecord,
  run: string,
  encounterId?: string
): boolean => {
  return recordedOutcomes(record).some(
    movement =>
      !movement.deletedAt &&
      (encounterId
        ? recordedOutcomeEpisodeId(movement) === encounterId
        : isSameDocumentBeforeLetterRule(movement.rut, run))
  );
};

const occupancyKey = (patient: DailyRecord['beds'][string]) =>
  patient.clinicalEpisodeId
    ? `episode:${patient.clinicalEpisodeId}`
    : documentKeyBeforeLetterRule(patient.rut);

export const indexReportOccupancy = (record: DailyRecord) => {
  const occupied = new Map<string, OccupiedBedEvidence>();
  const occupiedCribs = new Map<string, OccupiedClinicalCrib>();
  for (const [bedId, parent] of Object.entries(record.beds)) {
    // A crib may still be recorded even if the principal bed is now empty.
    const patient = parent?.clinicalCrib;
    if (isOccupied(patient)) {
      occupiedCribs.set(occupancyKey(patient) || `parent:${bedId}`, {
        parentBedId: bedId,
        parent,
        patient,
      });
    }
    if (!isOccupied(parent)) continue;
    const key = occupancyKey(parent);
    if (key) {
      const { patientName, rut, clinicalEpisodeId, admissionDate, admissionTime, location } =
        parent;
      occupied.set(key, {
        bedId,
        patientName,
        rut,
        clinicalEpisodeId,
        admissionDate,
        admissionTime,
        location,
      });
    }
  }
  return { occupied, occupiedCribs };
};

export const findOccupiedBed = (
  index: ReadonlyMap<string, OccupiedBedEvidence>,
  run?: string,
  episodeId?: string
): OccupiedBedEvidence | undefined =>
  (episodeId ? index.get(`episode:${episodeId}`) : undefined) ??
  (episodeId
    ? [...index.values()].find(entry => entry.clinicalEpisodeId === episodeId)
    : undefined) ??
  (normalizeRut(run)
    ? [...index.values()].find(entry => isSameDocumentBeforeLetterRule(entry.rut, run))
    : undefined);

export const findOccupiedClinicalCrib = (
  index: ReadonlyMap<string, OccupiedClinicalCrib>,
  run?: string,
  episodeId?: string,
  parentBedId?: string
): OccupiedClinicalCrib | undefined =>
  (episodeId ? index.get(`episode:${episodeId}`) : undefined) ??
  (episodeId
    ? [...index.values()].find(entry => entry.patient.clinicalEpisodeId === episodeId)
    : undefined) ??
  (normalizeRut(run)
    ? [...index.values()].find(entry => isSameDocumentBeforeLetterRule(entry.patient.rut, run))
    : undefined) ??
  (parentBedId ? index.get(`parent:${parentBedId}`) : undefined) ??
  (parentBedId ? [...index.values()].find(entry => entry.parentBedId === parentBedId) : undefined);

// A newborn can share the mother's document. An exact principal episode wins
// after promotion, but an exact crib episode must never fall back to the mother.
export const resolveReportedOccupant = (
  occupied: ReadonlyMap<string, OccupiedBedEvidence>,
  occupiedCribs: ReadonlyMap<string, OccupiedClinicalCrib>,
  run: string | undefined,
  episodeId: string | undefined
): OccupiedBedEvidence | undefined => {
  const reportedEpisode = String(episodeId ?? '').trim();
  if (reportedEpisode) {
    const principal = occupied.get(`episode:${reportedEpisode}`);
    if (principal || findOccupiedClinicalCrib(occupiedCribs, undefined, reportedEpisode))
      return principal;
  }
  return findOccupiedBed(occupied, run, reportedEpisode);
};

export const unchangedClinicalCribEpisodes = (
  diff: CensusImportDiff,
  occupied: ReadonlyMap<string, OccupiedClinicalCrib>
): Set<string> => {
  const plannedEpisodes = new Set(
    [
      ...diff.admissions,
      ...diff.updates,
      ...diff.moves,
      ...diff.pendingAdministrativeDischarges,
      ...diff.conflicts,
    ]
      .map(entry => entry.source?.encounterId)
      .filter(Boolean)
  );
  return new Set(
    (diff.activeClinicalCribs ?? [])
      .filter(
        crib =>
          !plannedEpisodes.has(crib.source.encounterId) &&
          Boolean(
            findOccupiedClinicalCrib(
              occupied,
              crib.patient.rut,
              crib.source.encounterId,
              crib.parentBedId
            )
          )
      )
      .map(crib => crib.source.encounterId)
  );
};
