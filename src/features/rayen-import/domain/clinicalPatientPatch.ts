import type { PatientData } from '@/types/domain/patient';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import { RAYEN_OWNED_CLINICAL_FIELDS } from '@/types/domain/rayenClinicalFields';
import { clinicalFieldValuesEqual } from './clinicalFieldCanonicalization';

interface ClinicalPatientPatchResult {
  patch: DailyRecordPatch;
  checkpointChanged: boolean;
  clinicalFieldCount: number;
}

/** Builds the allowlisted patient delta and classifies clinical vs checkpoint-only changes. */
export const buildClinicalPatientPatch = (
  patient: PatientData,
  merged: PatientData,
  bedId: string,
  clinicalCrib: boolean
): ClinicalPatientPatchResult => {
  const patch: DailyRecordPatch = {};
  const prefix = `beds.${bedId}${clinicalCrib ? '.clinicalCrib' : ''}`;
  let checkpointChanged = false;
  let clinicalFieldCount = 0;
  for (const field of RAYEN_OWNED_CLINICAL_FIELDS) {
    if (clinicalFieldValuesEqual(field, merged[field], patient[field])) continue;
    patch[`${prefix}.${field}`] = merged[field];
    if (field === 'clinicalSyncCheckpoint') checkpointChanged = true;
    else clinicalFieldCount += 1;
  }
  return { patch, checkpointChanged, clinicalFieldCount };
};
