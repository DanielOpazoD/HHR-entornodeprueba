import { isOccupiedCensusPatient as isOccupied } from './censusReconciliationPredicates';
import type { PatientData } from '@/types/domain/patient';

import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { RayenEncounter } from '../contracts/rayenSnapshot';

export const normalizePatientRut = (rut?: string): string =>
  (rut ?? '').replace(/[^0-9a-z]/gi, '').toUpperCase();

/** Compare the source's declared type before using a document as a substitute for an episode. */
export const hasCompatibleSourceDocumentType = (
  patient: Pick<PatientData, 'documentType'>,
  source: Pick<RayenEncounter, 'documentType'>
): boolean =>
  !source.documentType || !patient.documentType || patient.documentType === source.documentType;

/** Exact episode, or a legacy RUN with a complete matching admission stamp. */
export const matchesCensusEpisodeIdentity = (
  stored: PatientData,
  incoming: PatientData
): boolean =>
  stored.clinicalEpisodeId
    ? stored.clinicalEpisodeId === incoming.clinicalEpisodeId
    : Boolean(
        normalizePatientRut(stored.rut) &&
        normalizePatientRut(stored.rut) === normalizePatientRut(incoming.rut) &&
        stored.admissionDate &&
        stored.admissionTime &&
        stored.admissionDate === incoming.admissionDate &&
        stored.admissionTime === incoming.admissionTime
      );

export interface CurrentPatientRef {
  bedId: string;
  patient: PatientData;
}

export const hasUnverifiedCmaAliasIdentity = (
  current: CurrentPatientRef | undefined,
  bedId: string | null,
  incoming: PatientData
): boolean =>
  Boolean(
    current &&
    bedId === `CMA_${current.bedId}` &&
    !matchesCensusEpisodeIdentity(current.patient, incoming)
  );

export interface CensusPatientIdentityIndex {
  occupiedBedIds: ReadonlySet<string>;
  isUniqueSource: (encounter: RayenEncounter) => boolean;
  findCurrent: (encounter: RayenEncounter) => CurrentPatientRef | undefined;
  findCurrentCrib: (encounter: RayenEncounter) => CurrentPatientRef | undefined;
}

/** Indexes known episodes exactly; normalized RUN is used only for legacy occupants without one. */
export const createCensusPatientIdentityIndex = (
  current: DailyRecord,
  encounters: RayenEncounter[]
): CensusPatientIdentityIndex => {
  const principalByEpisode = new Map<string, CurrentPatientRef>();
  const legacyPrincipalsByRut = new Map<string, CurrentPatientRef[]>();
  const cribByEpisode = new Map<string, CurrentPatientRef>();
  const legacyCribsByRut = new Map<string, CurrentPatientRef[]>();
  const incomingRunCounts = new Map<string, number>();
  const seenRunEpisodes = new Set<string>();
  const occupiedBedIds = new Set<string>();

  for (const encounter of encounters) {
    const rut = normalizePatientRut(encounter.run);
    const episodeId = encounter.encounterId?.trim();
    const key = `${rut}:${episodeId}`;
    if (episodeId && seenRunEpisodes.has(key)) continue;
    if (episodeId) seenRunEpisodes.add(key);
    if (rut) incomingRunCounts.set(rut, (incomingRunCounts.get(rut) ?? 0) + 1);
  }

  const appendLegacy = (
    index: Map<string, CurrentPatientRef[]>,
    rut: string,
    ref: CurrentPatientRef
  ): void => {
    index.set(rut, [...(index.get(rut) ?? []), ref]);
  };

  for (const [bedId, patient] of Object.entries(current.beds)) {
    if (!isOccupied(patient)) continue;
    occupiedBedIds.add(bedId);
    const ref = { bedId, patient };
    if (patient.clinicalEpisodeId) principalByEpisode.set(patient.clinicalEpisodeId, ref);
    const rut = normalizePatientRut(patient.rut);
    // RUN is a legacy fallback only. Once HHR knows the episode, another hospitalization of the
    // same person must not inherit this bed or its pending movements.
    if (rut && !patient.clinicalEpisodeId) appendLegacy(legacyPrincipalsByRut, rut, ref);

    if (!isOccupied(patient.clinicalCrib)) continue;
    const cribRef = { bedId, patient: patient.clinicalCrib };
    if (patient.clinicalCrib.clinicalEpisodeId) {
      cribByEpisode.set(patient.clinicalCrib.clinicalEpisodeId, cribRef);
    }
    const cribRut = normalizePatientRut(patient.clinicalCrib.rut);
    if (cribRut && !patient.clinicalCrib.clinicalEpisodeId) {
      appendLegacy(legacyCribsByRut, cribRut, cribRef);
    }
  }

  const unambiguousLegacyMatch = (
    index: Map<string, CurrentPatientRef[]>,
    encounter: RayenEncounter
  ): CurrentPatientRef | undefined => {
    const rut = normalizePatientRut(encounter.run);
    if (!rut || incomingRunCounts.get(rut) !== 1) return undefined;
    const matches = index.get(rut);
    if (matches?.length !== 1) return undefined;
    const [match] = matches;
    return match && hasCompatibleSourceDocumentType(match.patient, encounter) ? match : undefined;
  };

  return {
    occupiedBedIds,
    isUniqueSource: encounter =>
      incomingRunCounts.get(normalizePatientRut(encounter.run)) === 1 &&
      !encounters.some(other => other !== encounter && other.encounterId === encounter.encounterId),
    findCurrent: encounter =>
      principalByEpisode.get(encounter.encounterId) ??
      unambiguousLegacyMatch(legacyPrincipalsByRut, encounter),
    findCurrentCrib: encounter =>
      cribByEpisode.get(encounter.encounterId) ??
      unambiguousLegacyMatch(legacyCribsByRut, encounter),
  };
};
