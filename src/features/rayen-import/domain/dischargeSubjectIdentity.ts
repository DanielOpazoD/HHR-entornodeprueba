import type { PatientData } from '@/types/domain/patient';

import type { DischargeEntry } from '../contracts/censusImportDiff';

import { isSameDocument, normalizeRut } from '@/utils/rutUtils';

/**
 * Ocupante manual (sin episodio) cuya identidad SÍ podrá verificarse al aplicar:
 * la misma regla que `matchesDischargeSubject` exige (RUN y sello de ingreso).
 * La planificación no debe prometer sobre un egreso que el apply rechazará.
 */
export const isVerifiableLegacyOccupant = (entry: DischargeEntry): boolean => {
  const expected = entry.expectedOccupant;
  const entryEpisode = String(entry.encounterId ?? entry.source?.encounterId ?? '').trim();
  return Boolean(
    expected &&
    !entryEpisode &&
    !String(expected.clinicalEpisodeId ?? '').trim() &&
    normalizeRut(expected.rut) &&
    expected.admissionDate &&
    expected.admissionTime
  );
};

export const matchesDischargeSubject = (patient: PatientData, entry: DischargeEntry): boolean => {
  const expected = entry.expectedOccupant;
  if (expected) {
    if (expected.clinicalEpisodeId) {
      return patient.clinicalEpisodeId === expected.clinicalEpisodeId;
    }
    const patientRun = normalizeRut(patient.rut);
    const expectedRun = normalizeRut(expected.rut);
    return Boolean(
      expected.admissionDate &&
      expected.admissionTime &&
      patientRun &&
      expectedRun &&
      isSameDocument(patient.rut, expected.rut) &&
      patient.admissionDate === expected.admissionDate &&
      patient.admissionTime === expected.admissionTime
    );
  }
  return matchesDischargeEpisode(patient, entry);
};

/** A RUN alone identifies the occupant only when both records lack an episode. */
export const matchesDischargeEpisode = (
  patient: PatientData,
  entry: Pick<DischargeEntry, 'encounterId' | 'source' | 'rut'>
): boolean => {
  const episode = entry.encounterId ?? entry.source?.encounterId;
  if (patient.clinicalEpisodeId || episode) return patient.clinicalEpisodeId === episode;
  const run = normalizeRut(patient.rut);
  return !!run && run === normalizeRut(entry.rut);
};
