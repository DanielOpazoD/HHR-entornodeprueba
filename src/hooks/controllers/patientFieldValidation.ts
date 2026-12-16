import type { PatientData } from '@/types/domain/patient';
import type { PatientFieldValue } from '@/types/valueTypes';
import { isFutureDate } from '@/utils/dateCoreUtils';
import { capitalizeWords } from '@/utils/stringUtils';
import { formatRut, hasNonRutLetter, isValidRut } from '@/utils/rutUtils';

export const processFieldValue = (
  field: keyof PatientData,
  value: PatientFieldValue,
  context?: Pick<PatientData, 'documentType'> & { isCrib?: boolean }
): { valid: boolean; value: PatientFieldValue; error?: string } => {
  if (typeof value !== 'string' || !value.trim()) return { valid: true, value };
  switch (field) {
    case 'patientName':
    case 'firstName':
    case 'lastName':
    case 'secondLastName':
      // Preserve the exact newborn designation (including "RN") entered in the crib.
      return { valid: true, value: context?.isCrib ? value : capitalizeWords(value.trim()) };
    case 'rut': {
      const text = value.trim();
      // Numeric passports can also pass the Chilean RUT checksum.
      if (context?.documentType === 'Pasaporte' || hasNonRutLetter(text))
        return { valid: true, value: text };
      const formatted = formatRut(text);
      return { valid: true, value: isValidRut(formatted) ? formatted : text };
    }
    case 'admissionDate':
      if (isFutureDate(value))
        return { valid: false, value, error: 'La fecha de ingreso no puede ser futura' };
  }
  return { valid: true, value };
};
