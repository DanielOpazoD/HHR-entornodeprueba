import type { PatientData } from '@/types/domain/patient';
import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { hasSamePatientEpisodeIdentity } from '@/domain/clinical-episode/patientEpisodeIdentityPolicy';

const hasIdentity = (patient: PatientData | undefined): boolean =>
  Boolean(
    patient &&
    [patient.clinicalEpisodeId, patient.rut, patient.patientName].some(value =>
      String(value ?? '').trim()
    )
  );

const documentTypeOf = (patient: PatientData): 'RUT' | 'Pasaporte' =>
  patient.documentType === 'Pasaporte' ? 'Pasaporte' : 'RUT';

const normalizeDocumentValue = (patient: PatientData): string => {
  const raw = String(patient.rut ?? '')
    .trim()
    .toUpperCase();
  return documentTypeOf(patient) === 'RUT' ? raw.replace(/[.\-\s]/g, '') : raw;
};

const hasSameDocument = (left: PatientData, right: PatientData): boolean => {
  if (documentTypeOf(left) !== documentTypeOf(right)) return false;
  const leftAccredited = resolveAccreditedClinicalEpisodeId(left);
  const rightAccredited = resolveAccreditedClinicalEpisodeId(right);
  // Two slots sharing the same accredited episode ID represent the same admission even when a
  // colleague corrects a typo in the patient's document number (still forbidding RUT <-> Pasaporte).
  if (leftAccredited && rightAccredited && leftAccredited === rightAccredited) {
    return true;
  }
  return normalizeDocumentValue(left) === normalizeDocumentValue(right);
};

/** Both slots empty, or the same patient and episode. A RUT never matches a passport. */
export const hasSameBedOccupant = (
  left: PatientData | undefined,
  right: PatientData | undefined
): boolean => {
  if (!hasIdentity(left) && !hasIdentity(right)) return true;
  return Boolean(
    left &&
    right &&
    hasIdentity(left) &&
    hasIdentity(right) &&
    hasSamePatientEpisodeIdentity(left, right) &&
    hasSameDocument(left, right)
  );
};
