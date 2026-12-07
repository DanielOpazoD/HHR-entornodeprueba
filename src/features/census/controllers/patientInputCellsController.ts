import type { PatientData } from '@/types/domain/patient';

import { PatientInputSchema } from '@/features/census/validation/inputSchemas';
import { isE2EEditableRecordOverrideEnabled } from '@/shared/runtime/e2eRuntime';

interface ResolvePatientInputCellsLockParams {
  readOnly: boolean;
  canEditField: ((field: keyof PatientData) => boolean) | null | undefined;
}

interface ResolvePatientRutErrorParams {
  documentType: PatientData['documentType'];
  rut: PatientData['rut'];
}

export const resolvePatientInputCellsLock = ({
  readOnly,
  canEditField,
}: ResolvePatientInputCellsLockParams): boolean => {
  if (isE2EEditableRecordOverrideEnabled()) {
    return false;
  }

  if (readOnly) {
    return true;
  }

  if (!canEditField) {
    return true;
  }

  return !canEditField('patientName');
};

export const resolvePatientRutValidationError = ({
  documentType,
  rut,
}: ResolvePatientRutErrorParams): boolean => {
  if (rut === '-') {
    return false;
  }

  if (documentType !== 'RUT' || !rut) {
    return false;
  }

  return !PatientInputSchema.shape.rut.safeParse(rut).success;
};
