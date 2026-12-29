import type { PatientData } from '@/types/domain/patient';

import type { CensusImportDiff } from '../contracts/censusImportDiff';
import type { RayenEncounter } from '../contracts/rayenSnapshot';

export const isOccupiedCensusPatient = (patient: PatientData | undefined): patient is PatientData =>
  !!patient && !!patient.patientName?.trim() && !patient.isBlocked;

// A partial bed (for example a crib without a principal name) is not a free destination.
export const isFreeReviewBed = (p: PatientData) =>
  !p.isBlocked &&
  !p.patientName?.trim() &&
  !p.rut?.trim() &&
  !p.clinicalEpisodeId &&
  !p.clinicalCrib &&
  p.bedMode !== 'Cuna';

export const isUnavailableForAdmission = (
  patient: PatientData | undefined
): patient is PatientData => {
  if (!patient) return false;
  const crib = patient.clinicalCrib;
  return (
    Boolean(patient.isBlocked) || isOccupiedCensusPatient(patient) || isOccupiedCensusPatient(crib)
  );
};

export const isDischargedEncounter = (encounter: RayenEncounter): boolean =>
  !!encounter.hasMedicalDischarge ||
  !!encounter.hasNurseDischarge ||
  !!encounter.dischargeDatetime ||
  !!encounter.isDead;

/** True when the generated diff still requires an explicit human decision. */
export const requiresReview = (diff: CensusImportDiff): boolean =>
  (diff.neonatalSourceChanges?.length ?? 0) > 0 ||
  (diff.neonatalPlacementReviews?.length ?? 0) > 0 ||
  (diff.maternalDischargeReviews?.length ?? 0) > 0 ||
  diff.conflicts.length > 0 ||
  diff.pendingAdministrativeDischarges.length > 0 ||
  (diff.reportEgresos?.length ?? 0) > 0 ||
  (diff.clinicalCribDischargeRepairs?.length ?? 0) > 0;
