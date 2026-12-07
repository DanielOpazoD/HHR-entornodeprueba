import type { PatientData } from '@/types/domain/patient';

import { createEmptyPatient } from '@/domain/patient/patientFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';

import type { ClinicalCribCreateRequest } from '@/types/domain/intentionalBedClear';
import { resolveClinicalEpisodeIdForAdmission } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import {
  buildConfirmedBedOccupantIdentity,
  canRebaseIntentionalBedClear,
} from '@/hooks/controllers/intentionalBedClearController';

export const resolveMotherLabel = (patient: PatientData): string => {
  const fullNameFromParts = [patient.firstName, patient.lastName, patient.secondLastName]
    .map(part => (part || '').trim())
    .filter(Boolean)
    .join(' ');
  const fallbackName = (patient.patientName || '').trim();
  return fullNameFromParts || fallbackName || 'Madre';
};

export const buildClinicalCribDraft = (bedId: string, parentPatient: PatientData): PatientData => {
  const newCrib = createEmptyPatient(bedId);
  newCrib.bedMode = 'Cuna';
  newCrib.identityStatus = 'provisional';
  newCrib.patientName = `RN de ${resolveMotherLabel(parentPatient)}`;
  newCrib.firstName = '';
  newCrib.lastName = '';
  newCrib.secondLastName = '';
  newCrib.rut = '';
  newCrib.documentType = 'RUT';
  // A manually-created crib is its own clinical episode. Persisting the identifier in the
  // original command lets later destructive actions distinguish this crib from a replacement
  // that happens to receive the same generated display name.
  newCrib.clinicalEpisodeId = resolveClinicalEpisodeIdForAdmission(newCrib);
  return newCrib;
};

export const buildClinicalCribPatch = (
  bedId: string,
  parentPatient: PatientData
): DailyRecordPatch => {
  return {
    [`beds.${bedId}.clinicalCrib`]: buildClinicalCribDraft(bedId, parentPatient),
    [`beds.${bedId}.hasCompanionCrib`]: false,
  } as DailyRecordPatch;
};

export const canApplyClinicalCribCreate = (
  request: ClinicalCribCreateRequest,
  candidate: DailyRecord | null | undefined
): candidate is DailyRecord =>
  canRebaseIntentionalBedClear(
    {
      bedId: request.bedId,
      confirmedLastUpdated: request.confirmedLastUpdated,
      confirmedOccupant: request.confirmedParent,
      confirmedAssociatedCrib: null,
    },
    candidate
  );

export const rebaseClinicalCribCreate = (
  request: ClinicalCribCreateRequest,
  candidate: DailyRecord
): ClinicalCribCreateRequest => {
  const parent = candidate.beds[request.bedId];
  return {
    ...request,
    confirmedLastUpdated: candidate.lastUpdated,
    confirmedParent: parent ? buildConfirmedBedOccupantIdentity(parent) : request.confirmedParent,
  };
};

export const rebaseClinicalCribCreatePatch = (
  patch: DailyRecordPatch,
  request: ClinicalCribCreateRequest,
  candidate: DailyRecord
): DailyRecordPatch => {
  const cribPath = `beds.${request.bedId}.clinicalCrib`;
  const cribDraft = patch[cribPath];
  const parent = candidate.beds[request.bedId];
  if (!parent || !cribDraft || typeof cribDraft !== 'object' || Array.isArray(cribDraft)) {
    return patch;
  }
  return {
    ...patch,
    [cribPath]: {
      ...cribDraft,
      patientName: `RN de ${resolveMotherLabel(parent)}`,
    },
  } as DailyRecordPatch;
};
