import type { PatientData } from '@/types/domain/patient';

import { normalizeNameSpacing } from '@/utils/legacyNameParts';
import {
  formatCensusPatientName,
  formatPatientDisplayName,
} from '@/features/census/domain/patientNameDisplayUtils';

export interface ResolveNameInputStateParams {
  data: PatientData;
  isSubRow?: boolean;
  isEmpty?: boolean;
  readOnly?: boolean;
}

export interface NameInputState {
  fullName: string;
  /** Visible label: an editable provisional name stays whole so typing never truncates it. */
  displayName: string;
  canEditInlineName: boolean;
}

export const resolveNameInputState = ({
  data,
  isSubRow = false,
  isEmpty = false,
  readOnly = false,
}: ResolveNameInputStateParams): NameInputState => {
  const stored = normalizeNameSpacing(data.patientName || '');
  const parts = normalizeNameSpacing(
    [data.firstName, data.lastName, data.secondLastName].join(' ')
  );
  const rut = data.rut?.trim();
  const official = data.identityStatus
    ? data.identityStatus === 'official'
    : Boolean(parts && rut && rut !== '-');
  const isProvisionalClinicalCrib = isSubRow && !official;
  // Un nombre provisional se edita completo. Si el desglose quedó desactualizado,
  // prevalece el nombre guardado.
  const useParts =
    !isProvisionalClinicalCrib && (!stored || parts.toLowerCase() === stored.toLowerCase());
  const fullName = formatCensusPatientName(useParts ? parts : stored);

  return {
    fullName,
    displayName: isProvisionalClinicalCrib
      ? fullName
      : formatCensusPatientName(formatPatientDisplayName(data)),
    canEditInlineName: isProvisionalClinicalCrib && !readOnly && !isEmpty,
  };
};
