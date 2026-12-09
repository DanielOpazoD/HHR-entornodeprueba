import type { PatientData } from '@/types/domain/patient';

import {
  resolveCmaHistoricalAdmissionDate,
  resolveMovementDocumentType,
  resolveMovementHistoricalAdmissionDate,
  type CMAData,
  type DischargeData,
} from '@/types/domain/movements';

import { createEmptyPatient } from '@/domain/patient/patientFactory';

const applyMovementEpisodeId = <T extends PatientData>(
  patient: T,
  clinicalEpisodeId?: string
): T => ({
  ...patient,
  clinicalEpisodeId: clinicalEpisodeId || patient.clinicalEpisodeId,
});

export const buildDischargeClinicalDocumentsPatientSnapshot = (
  item: DischargeData,
  recordDate: string
): PatientData => {
  if (item.originalData) {
    return applyMovementEpisodeId(item.originalData, item.clinicalEpisodeId);
  }

  const admissionDate =
    resolveMovementHistoricalAdmissionDate(item) || item.movementDate || recordDate;
  return {
    ...createEmptyPatient(item.bedId),
    bedName: item.bedName,
    patientName: item.patientName,
    rut: item.rut,
    documentType: resolveMovementDocumentType(item),
    age: item.age || '',
    insurance: item.insurance as PatientData['insurance'],
    origin: item.origin as PatientData['origin'],
    isRapanui: item.isRapanui,
    pathology: item.diagnosis,
    specialty: item.specialty as PatientData['specialty'],
    admissionDate,
    firstSeenDate: item.admissionDate ? admissionDate : undefined,
    clinicalEpisodeId: item.clinicalEpisodeId,
  };
};

export const buildCmaClinicalDocumentsPatientSnapshot = (
  item: CMAData,
  recordDate: string
): PatientData => {
  if (item.originalData) {
    return applyMovementEpisodeId(item.originalData, item.clinicalEpisodeId);
  }

  const admissionDate = resolveCmaHistoricalAdmissionDate(item) || recordDate;
  return {
    ...createEmptyPatient(item.originalBedId || item.id),
    bedName: item.bedName,
    patientName: item.patientName,
    rut: item.rut,
    documentType: resolveMovementDocumentType(item),
    age: item.age,
    birthDate: item.birthDate,
    biologicalSex: item.biologicalSex,
    insurance: item.insurance,
    admissionOrigin: item.admissionOrigin,
    admissionOriginDetails: item.admissionOriginDetails,
    origin: item.origin,
    isRapanui: item.isRapanui,
    pathology: item.diagnosis,
    cie10Code: item.cie10Code,
    cie10Description: item.cie10Description,
    specialty: item.specialty as PatientData['specialty'],
    admissionDate,
    clinicalEpisodeId: item.clinicalEpisodeId,
  };
};
