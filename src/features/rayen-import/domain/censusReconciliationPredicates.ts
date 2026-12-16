import type { PatientData } from '@/types/domain/patient';

import type { CensusImportDiff } from '../contracts/censusImportDiff';
import type { RayenEncounter } from '../contracts/rayenSnapshot';

export const isOccupiedCensusPatient = (patient: PatientData | undefined): patient is PatientData =>
  !!patient && !!patient.patientName?.trim() && !patient.isBlocked;

export const isUnavailableForAdmission = (
  patient: PatientData | undefined
): patient is PatientData => !!patient?.isBlocked || isOccupiedCensusPatient(patient);

export const isDischargedEncounter = (encounter: RayenEncounter): boolean =>
  !!encounter.hasMedicalDischarge ||
  !!encounter.hasNurseDischarge ||
  !!encounter.dischargeDatetime ||
  !!encounter.isDead;

/** True when the generated diff still requires an explicit human decision. */
export const requiresReview = (diff: CensusImportDiff): boolean =>
  (diff.neonatalSourceChanges?.length ?? 0) > 0 ||
  (diff.neonatalPlacementReviews?.length ?? 0) > 0 ||
  diff.conflicts.length > 0 ||
  diff.pendingAdministrativeDischarges.length > 0 ||
  (diff.reportEgresos?.length ?? 0) > 0 ||
  (diff.clinicalCribDischargeRepairs?.length ?? 0) > 0;
