import type { PatientData } from '@/types/domain/patient';

import { buildClinicalEpisodeKey } from '@/domain/clinical-episode/clinicalEpisode';
import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { documentIdentityKey } from '@/utils/rutUtils';

const EPISODE_SCOPED_PATIENT_STRUCTURED_FIELDS = new Set([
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

const resolveEpisodeAnchor = (patient: PatientData | undefined): string =>
  normalizeEpisodeValue(patient?.firstSeenDate) || normalizeEpisodeValue(patient?.admissionDate);

const resolveEpisodeTime = (patient: PatientData | undefined): string =>
  normalizeEpisodeValue(patient?.admissionTime);

const resolvePersistedClinicalEpisodeId = (patient: PatientData | undefined): string =>
  normalizeEpisodeValue(patient?.clinicalEpisodeId);

const resolveDocumentKey = (patient: PatientData | undefined): string =>
  documentIdentityKey(patient?.rut, patient?.documentType);

const resolveEpisodeTuple = (patient: PatientData | undefined): string => {
  if (!patient) return '';
  const documentKey = resolveDocumentKey(patient);
  const anchor = resolveEpisodeAnchor(patient);
  if (!documentKey || !anchor) return '';
  const time = resolveEpisodeTime(patient);
  return normalizeEpisodeValue(buildClinicalEpisodeKey(documentKey, anchor, time));
};

const areSameRutEpisode = (
  remotePatient: PatientData | undefined,
  localPatient: PatientData | undefined
): boolean => {
  const remoteEpisode = resolveEpisodeTuple(remotePatient);
  const localEpisode = resolveEpisodeTuple(localPatient);
  if (!remoteEpisode || !localEpisode) {
    return true;
  }

  if (remoteEpisode === localEpisode) {
    return true;
  }

  const remoteTime = resolveEpisodeTime(remotePatient);
  const localTime = resolveEpisodeTime(localPatient);
  if (remoteTime || localTime) {
    return false;
  }

  return false;
};

export const shouldPreserveLocalPatientNarrative = (
  remotePatient: PatientData | undefined,
  localPatient: PatientData | undefined
): boolean => {
  if (!remotePatient || !localPatient) {
    return true;
  }

  const remoteClinicalEpisodeId = resolvePersistedClinicalEpisodeId(remotePatient);
  const localClinicalEpisodeId = resolvePersistedClinicalEpisodeId(localPatient);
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

  const remoteDocumentKey = resolveDocumentKey(remotePatient);
  const localDocumentKey = resolveDocumentKey(localPatient);
  if (remoteDocumentKey && localDocumentKey) {
    if (remoteDocumentKey !== localDocumentKey) {
      return false;
    }
    return areSameRutEpisode(remotePatient, localPatient);
  }

  if (remoteDocumentKey || localDocumentKey) {
    const remoteName = normalizeEpisodeValue(remotePatient.patientName);
    const localName = normalizeEpisodeValue(localPatient.patientName);
    if (remoteName && localName && remoteName !== localName) {
      return false;
    }
    const remoteEpisode = resolveEpisodeAnchor(remotePatient);
    const localEpisode = resolveEpisodeAnchor(localPatient);
    if (remoteEpisode && localEpisode && remoteEpisode !== localEpisode) {
      return false;
    }
    const remoteTime = resolveEpisodeTime(remotePatient);
    const localTime = resolveEpisodeTime(localPatient);
    if (remoteTime && localTime && remoteTime !== localTime) {
      return false;
    }
    return true;
  }

  const remoteEpisode = resolveEpisodeAnchor(remotePatient);
  const localEpisode = resolveEpisodeAnchor(localPatient);
  const remoteName = normalizeEpisodeValue(remotePatient.patientName);
  const localName = normalizeEpisodeValue(localPatient.patientName);
  if (remoteName && localName && remoteName !== localName) {
    if (remoteEpisode && localEpisode) {
      return remoteEpisode === localEpisode;
    }
    return !remoteEpisode && !localEpisode;
  }

  return !remoteEpisode || !localEpisode || remoteEpisode === localEpisode;
};

export const shouldUseRemoteEpisodeScopedValue = (
  field: string,
  remotePatient: PatientData | undefined,
  localPatient: PatientData | undefined
): boolean =>
  EPISODE_SCOPED_PATIENT_STRUCTURED_FIELDS.has(field) &&
  !shouldPreserveLocalPatientNarrative(remotePatient, localPatient);

export const hasPatientIdentityOrClinicalContent = (patient: PatientData | undefined): boolean => {
  if (!patient) return false;
  return Boolean(
    String(patient.patientName || '').trim() ||
    String(patient.rut || '').trim() ||
    String(patient.pathology || '').trim() ||
    String(patient.admissionDate || '').trim()
  );
};

export const isLocallyClearedPatient = (patient: PatientData | undefined): boolean =>
  Boolean(
    patient &&
    !String(patient.patientName || '').trim() &&
    !String(patient.rut || '').trim() &&
    !String(patient.pathology || '').trim() &&
    !String(patient.admissionDate || '').trim()
  );
