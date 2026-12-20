import type { AdmitPatientInput } from '@/features/census/controllers/admitPatientController';
import type { PatientData } from '@/types/domain/patient';
import { hasMeaningfulPatientIdentity } from '@/utils/patientDocumentIdentity';

const admissionFields = ['patientName', 'rut', 'admissionDate', 'pathology'] as const;
const allowedFields = new Set<string>(admissionFields);

const trimmedText = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

export type EmptyBedSaveAction =
  | { kind: 'noop' }
  | { kind: 'admit-command'; input: Pick<AdmitPatientInput, (typeof admissionFields)[number]> }
  | { kind: 'legacy-dispatch'; input: Partial<PatientData> };

export const resolveEmptyBedSaveAction = (fields: Partial<PatientData>): EmptyBedSaveAction => {
  if (!hasMeaningfulPatientIdentity(fields)) return { kind: 'noop' };

  const patientName = trimmedText(fields.patientName);
  const rut = trimmedText(fields.rut);
  const admissionDate = trimmedText(fields.admissionDate);

  // Keep mixed edits together so no field is dropped and the save is audited only once.
  if (
    !patientName ||
    !rut ||
    !admissionDate ||
    Object.keys(fields).some(key => !allowedFields.has(key))
  ) {
    return { kind: 'legacy-dispatch', input: fields };
  }

  const pathology = typeof fields.pathology === 'string' ? fields.pathology : undefined;
  return { kind: 'admit-command', input: { patientName, rut, admissionDate, pathology } };
};
