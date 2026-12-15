import type { PatientData } from '@/types/domain/patient';

import type { DailyRecord } from '@/types/domain/dailyRecord';

export interface ClinicalFillCandidate {
  bedId: string;
  patient: PatientData;
  clinicalCrib: boolean;
}

type EligibleClinicalPatient = PatientData & {
  clinicalEpisodeId: string;
  patientName: string;
};

const isEligible = (patient: PatientData | undefined): patient is EligibleClinicalPatient =>
  !!patient?.clinicalEpisodeId && !!patient.patientName?.trim();

export const collectClinicalFillCandidates = (
  record: DailyRecord,
  allowedClinicalEpisodeIds?: readonly string[]
): ClinicalFillCandidate[] => {
  const allowed = allowedClinicalEpisodeIds ? new Set(allowedClinicalEpisodeIds) : null;
  return Object.entries(record.beds).flatMap(([bedId, patient]) => {
    const candidates: ClinicalFillCandidate[] = [];
    if (isEligible(patient) && (!allowed || allowed.has(patient.clinicalEpisodeId))) {
      candidates.push({ bedId, patient, clinicalCrib: false });
    }
    if (
      isEligible(patient?.clinicalCrib) &&
      (!allowed || allowed.has(patient.clinicalCrib.clinicalEpisodeId))
    ) {
      candidates.push({ bedId, patient: patient.clinicalCrib, clinicalCrib: true });
    }
    return candidates;
  });
};

export const countClinicalFillEligiblePatients = (
  record: DailyRecord,
  allowedClinicalEpisodeIds?: readonly string[]
): number => collectClinicalFillCandidates(record, allowedClinicalEpisodeIds).length;

// A duplicate remains ambiguous even if a third bed or crib reports the same episode.
export function uniqueClinicalEpisodes(candidates: ClinicalFillCandidate[]) {
  const index = new Map<string, ClinicalFillCandidate | null>();
  for (const candidate of candidates) {
    const id = candidate.patient.clinicalEpisodeId;
    if (id) index.set(id, index.has(id) ? null : candidate);
  }
  return index;
}
