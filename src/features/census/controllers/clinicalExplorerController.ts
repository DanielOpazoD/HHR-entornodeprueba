import type { PatientData } from '@/types/domain/patient';

import type { UnifiedBedRow } from '@/features/census/types/censusTableTypes';
import { isValidRut, normalizeRut } from '@/utils/rutUtils';
import { foldSearchText } from '@/utils/stringUtils';

export interface ClinicalExplorerPatient {
  bedId: string;
  episodeId: string;
  data: PatientData;
}

/** Same eligibility as the row triggers: every source needs a real RUT and an Eloísa episode. */
export const canExploreClinicalPatient = (data: PatientData): boolean => {
  const rut = data.rut.trim();
  return Boolean(
    data.patientName.trim() &&
    rut &&
    rut !== '-' &&
    data.documentType !== 'Pasaporte' &&
    isValidRut(rut) &&
    data.clinicalEpisodeId?.trim()
  );
};

/** Patients of the census day in bed order. Cribs are left out, as the lab and MMRAD triggers do. */
export const listClinicalExplorerPatients = (
  rows: readonly UnifiedBedRow[]
): ClinicalExplorerPatient[] =>
  rows.flatMap(row =>
    row.kind === 'occupied' && !row.isSubRow && canExploreClinicalPatient(row.data)
      ? [{ bedId: row.bed.id, episodeId: row.data.clinicalEpisodeId!.trim(), data: row.data }]
      : []
  );

/** Who a request is for: patient and episode (ID-01), never the bed, which is only a place. */
export const clinicalExplorerPatientIdentity = (patient: ClinicalExplorerPatient): string =>
  `${normalizeRut(patient.data.rut)}:${patient.episodeId}`;

export interface ClinicalExplorerExamCandidate {
  key: string;
  /** Where the patient is now. */
  label: string;
  data: PatientData;
}

/**
 * Patients a laboratory request may include, once each. If the census lists one patient and
 * episode in two beds, the first bed in census order stands for that person.
 */
export const listClinicalExplorerExamCandidates = (
  patients: ClinicalExplorerPatient[]
): ClinicalExplorerExamCandidate[] => {
  const seen = new Set<string>();
  return patients.flatMap(patient => {
    const key = clinicalExplorerPatientIdentity(patient);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ key, label: patient.bedId, data: patient.data }];
  });
};

export const filterClinicalExplorerPatients = (
  patients: ClinicalExplorerPatient[],
  query: string
): ClinicalExplorerPatient[] => {
  const needle = foldSearchText(query);
  if (!needle) return patients;
  return patients.filter(patient =>
    foldSearchText(`${patient.data.patientName} ${patient.data.rut} ${patient.bedId}`).includes(
      needle
    )
  );
};

/** The bed before or after the current one in census order; null at either end. */
export const resolveClinicalExplorerNeighbour = (
  patients: ClinicalExplorerPatient[],
  bedId: string,
  step: -1 | 1
): string | null => {
  const index = patients.findIndex(patient => patient.bedId === bedId);
  if (index < 0) return null;
  return patients[index + step]?.bedId ?? null;
};

/** The patient topics the «Accesos» ring can open, each read from the patient's own identifiers. */
export interface PatientClinicalTopics {
  clinicalPanel: boolean;
  laboratory: boolean;
  imaging: boolean;
  clinicalExplorer: boolean;
}

const NO_CLINICAL_TOPICS: PatientClinicalTopics = {
  clinicalPanel: false,
  laboratory: false,
  imaging: false,
  clinicalExplorer: false,
};

// Syslab and MMRAD search by Chilean RUT; a passport is never compared as one.
const hasChileanRut = (patient: PatientData): boolean => {
  const rut = patient.rut.trim();
  return Boolean(rut && rut !== '-' && patient.documentType !== 'Pasaporte');
};

export const resolvePatientClinicalTopics = (patient?: PatientData): PatientClinicalTopics => {
  if (!patient?.patientName.trim()) return NO_CLINICAL_TOPICS;
  const episode = Boolean(patient.clinicalEpisodeId?.trim());
  return {
    // The panel and the laboratory search are fetched by Eloísa episode.
    clinicalPanel: episode,
    laboratory: episode && hasChileanRut(patient),
    imaging: hasChileanRut(patient) && isValidRut(patient.rut.trim()),
    clinicalExplorer: canExploreClinicalPatient(patient),
  };
};
