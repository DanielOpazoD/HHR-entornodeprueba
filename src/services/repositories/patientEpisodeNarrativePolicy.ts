import type { PatientData } from '@/types/domain/patient';

import { buildClinicalEpisodeKey } from '@/domain/clinical-episode/clinicalEpisode';
import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { documentIdentityKey } from '@/utils/rutUtils';

export const EPISODE_SCOPED_PATIENT_STRUCTURED_FIELDS: ReadonlySet<string> = new Set([
  'clinicalEvents',
  'devices',
  'deviceDetails',
  'deviceInstanceHistory',
  'medicalHandoffEntries',
]);

const normalizeEpisodeValue = (value: unknown): string =>
  String(value || '')
    .trim()
    .toLowerCase();

const resolveEpisodeAnchor = (patient: PatientData): string =>
  normalizeEpisodeValue(patient.firstSeenDate) || normalizeEpisodeValue(patient.admissionDate);

export const shouldPreserveLocalPatientNarrative = (
  remotePatient: PatientData | undefined,
  localPatient: PatientData | undefined
): boolean => {
  if (!remotePatient || !localPatient) {
    return true;
  }

  const remoteClinicalEpisodeId = normalizeEpisodeValue(remotePatient.clinicalEpisodeId);
  const localClinicalEpisodeId = normalizeEpisodeValue(localPatient.clinicalEpisodeId);
  if (remoteClinicalEpisodeId && localClinicalEpisodeId) {
    if (remoteClinicalEpisodeId === localClinicalEpisodeId) {
      return true;
    }
    if (
      resolveAccreditedClinicalEpisodeId(remotePatient) &&
      resolveAccreditedClinicalEpisodeId(localPatient)
    ) {
      return false;
    }
  }

  const remoteDocument = documentIdentityKey(remotePatient.rut, remotePatient.documentType);
  const localDocument = documentIdentityKey(localPatient.rut, localPatient.documentType);
  const remoteAnchor = resolveEpisodeAnchor(remotePatient);
  const localAnchor = resolveEpisodeAnchor(localPatient);
  if (remoteDocument && localDocument) {
    if (remoteDocument !== localDocument) return false;
    if (!remoteAnchor || !localAnchor) return true;
    return (
      buildClinicalEpisodeKey(
        remoteDocument,
        remoteAnchor,
        normalizeEpisodeValue(remotePatient.admissionTime)
      ) ===
      buildClinicalEpisodeKey(
        localDocument,
        localAnchor,
        normalizeEpisodeValue(localPatient.admissionTime)
      )
    );
  }

  const remoteName = normalizeEpisodeValue(remotePatient.patientName);
  const localName = normalizeEpisodeValue(localPatient.patientName);
  const namesDiffer = remoteName && localName && remoteName !== localName;
  if (!remoteDocument && !localDocument) {
    // Legacy rows without documents tolerate a missing anchor only when names do not conflict.
    return namesDiffer
      ? remoteAnchor === localAnchor
      : !remoteAnchor || !localAnchor || remoteAnchor === localAnchor;
  }
  if (namesDiffer || (remoteAnchor && localAnchor && remoteAnchor !== localAnchor)) return false;
  const remoteTime = normalizeEpisodeValue(remotePatient.admissionTime);
  const localTime = normalizeEpisodeValue(localPatient.admissionTime);
  return !remoteTime || !localTime || remoteTime === localTime;
};

export const hasPatientIdentityOrClinicalContent = (patient: PatientData): boolean =>
  [patient.patientName, patient.rut, patient.pathology, patient.admissionDate].some(value =>
    String(value || '').trim()
  );
