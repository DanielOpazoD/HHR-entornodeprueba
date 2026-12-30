import type { PatientData } from '@/types/domain/patient';

import {
  resolveCmaHistoricalAdmissionDate,
  resolveMovementDocumentType,
  resolveMovementHistoricalAdmissionDate,
  type CMAData,
  type DischargeData,
  type TransferData,
} from '@/types/domain/movements';

import { createEmptyPatient } from '@/domain/patient/patientFactory';

const movementPatient = (
  item: DischargeData | TransferData | CMAData,
  bedId: string
): PatientData => ({
  ...createEmptyPatient(bedId),
  bedName: item.bedName,
  patientName: item.patientName,
  rut: item.rut,
  documentType: resolveMovementDocumentType(item),
  insurance: item.insurance as PatientData['insurance'],
  origin: item.origin as PatientData['origin'],
  isRapanui: item.isRapanui,
  pathology: item.diagnosis,
  specialty: item.specialty as PatientData['specialty'],
  clinicalEpisodeId: item.clinicalEpisodeId,
});

const originalPatient = ({
  originalData,
  clinicalEpisodeId,
}: DischargeData | TransferData | CMAData) =>
  originalData && {
    ...originalData,
    clinicalEpisodeId: clinicalEpisodeId || originalData.clinicalEpisodeId,
  };

const buildExitClinicalDocumentsPatientSnapshot = (
  item: DischargeData | TransferData,
  recordDate: string
): PatientData => {
  const original = originalPatient(item);
  if (original) return original;
  const admissionDate =
    resolveMovementHistoricalAdmissionDate(item) || item.movementDate || recordDate;
  return {
    ...movementPatient(item, item.bedId),
    age: item.age || '',
    admissionDate,
    firstSeenDate: item.admissionDate ? admissionDate : undefined,
  };
};

export const buildDischargeClinicalDocumentsPatientSnapshot = (
  item: DischargeData,
  recordDate: string
): PatientData => buildExitClinicalDocumentsPatientSnapshot(item, recordDate);

export const buildTransferClinicalDocumentsPatientSnapshot = (
  item: TransferData,
  recordDate: string
): PatientData => buildExitClinicalDocumentsPatientSnapshot(item, recordDate);

export const buildCmaClinicalDocumentsPatientSnapshot = (
  item: CMAData,
  recordDate: string
): PatientData =>
  originalPatient(item) ?? {
    ...movementPatient(item, item.originalBedId || item.id),
    age: item.age,
    birthDate: item.birthDate,
    biologicalSex: item.biologicalSex,
    admissionOrigin: item.admissionOrigin,
    admissionOriginDetails: item.admissionOriginDetails,
    cie10Code: item.cie10Code,
    cie10Description: item.cie10Description,
    admissionDate: resolveCmaHistoricalAdmissionDate(item) || recordDate,
  };
