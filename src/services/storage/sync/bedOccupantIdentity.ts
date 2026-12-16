import type { PatientData } from '@/types/domain/patient';
import { hasSamePatientEpisodeIdentity } from '@/domain/clinical-episode/patientEpisodeIdentityPolicy';

const hasIdentity = (patient: PatientData | undefined): patient is PatientData =>
  Boolean(
    patient &&
    [patient.clinicalEpisodeId, patient.rut, patient.patientName].some(value =>
      String(value ?? '').trim()
    )
  );

const documentOf = (patient: PatientData): string => {
  const type = patient.documentType === 'Pasaporte' ? 'Pasaporte' : 'RUT';
  const raw = String(patient.rut ?? '')
    .trim()
    .toUpperCase();
  const normalized = type === 'RUT' ? raw.replace(/[.\-\s]/g, '') : raw;
  return `${type}:${normalized}`;
};

/** Both slots empty, or the same patient and episode. A RUT never matches a passport. */
export const hasSameBedOccupant = (
  left: PatientData | undefined,
  right: PatientData | undefined
): boolean => {
  if (!hasIdentity(left)) return !hasIdentity(right);
  return (
    hasIdentity(right) &&
    hasSamePatientEpisodeIdentity(left, right) &&
    documentOf(left) === documentOf(right)
  );
};
