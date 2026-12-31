import type { DischargeType } from '@/types/domain/movements';

export const EVACUATION_METHODS = ['Avión comercial', 'Aerocardal', 'Avión FACH', 'Otro'] as const;
export type EvacuationMethod = (typeof EVACUATION_METHODS)[number];
export type EvacuationMethodSelection = EvacuationMethod | '';
export const DEFAULT_EVACUATION_METHOD: EvacuationMethod = EVACUATION_METHODS[0];
export const EVACUATION_METHOD_AEROCARDAL: EvacuationMethod = 'Aerocardal';
export const EVACUATION_METHOD_COMMERCIAL: EvacuationMethod = 'Avión comercial';
export const EVACUATION_METHOD_OTHER: EvacuationMethod = 'Otro';

export const RECEIVING_CENTERS = [
  'Hospital Salvador',
  'Instituto Nacional del Tórax',
  'Hospital Tisné',
  'Hospital Dr. Luis Calvo Mackenna',
  'Hospital Horwitz',
  'Instituto de Neurocirugía',
  'Hospital de Urgencia Asistencia Pública',
  'Extrasistema',
  'Otro',
] as const;
export type ReceivingCenter = (typeof RECEIVING_CENTERS)[number];
export type ReceivingCenterSelection = ReceivingCenter | '';
export const DEFAULT_RECEIVING_CENTER: ReceivingCenter = RECEIVING_CENTERS[0];
export const RECEIVING_CENTER_OTHER: ReceivingCenter = 'Otro';
export const RECEIVING_CENTER_EXTRASYSTEM: ReceivingCenter = 'Extrasistema';

export const DISCHARGE_STATUSES = ['Vivo', 'Fallecido'] as const;
export type DischargeStatus = (typeof DISCHARGE_STATUSES)[number];
export const DEFAULT_DISCHARGE_STATUS: DischargeStatus = DISCHARGE_STATUSES[0];

export const DISCHARGE_TYPES = [
  'Domicilio (Habitual)',
  'Voluntaria',
  'Fuga',
  'Otra',
] as const satisfies readonly DischargeType[];
export const DEFAULT_DISCHARGE_TYPE: DischargeType = DISCHARGE_TYPES[0];
export const DISCHARGE_TYPE_OTHER: DischargeType = 'Otra';

export const TRANSFER_ESCORT_OPTIONS = ['Enfermera', 'TENS', 'Matrona'] as const;
export type TransferEscortOption = (typeof TRANSFER_ESCORT_OPTIONS)[number];
export const DEFAULT_TRANSFER_ESCORT: TransferEscortOption = TRANSFER_ESCORT_OPTIONS[0];

export const isTransferEscortOption = (value: string): value is TransferEscortOption =>
  (TRANSFER_ESCORT_OPTIONS as readonly string[]).includes(value);

export const isEvacuationMethod = (value: string): value is EvacuationMethod =>
  (EVACUATION_METHODS as readonly string[]).includes(value);

export const isReceivingCenter = (value: string): value is ReceivingCenter =>
  (RECEIVING_CENTERS as readonly string[]).includes(value);

export const normalizeEvacuationMethod = (value?: string): EvacuationMethod =>
  value && isEvacuationMethod(value) ? value : DEFAULT_EVACUATION_METHOD;

export const normalizeReceivingCenter = (value?: string): ReceivingCenter =>
  value && isReceivingCenter(value) ? value : DEFAULT_RECEIVING_CENTER;

export const resolveTransferEditEvacuationMethod = (
  value?: string,
  otherValue?: string
): { evacuationMethod: EvacuationMethodSelection; evacuationMethodOther: string } => {
  const trimmed = value?.trim() ?? '';
  if (!trimmed) {
    return { evacuationMethod: '', evacuationMethodOther: '' };
  }
  if (trimmed === EVACUATION_METHOD_OTHER) {
    return {
      evacuationMethod: EVACUATION_METHOD_OTHER,
      evacuationMethodOther: otherValue?.trim() ?? '',
    };
  }
  if (isEvacuationMethod(trimmed)) {
    return { evacuationMethod: trimmed, evacuationMethodOther: '' };
  }
  return { evacuationMethod: EVACUATION_METHOD_OTHER, evacuationMethodOther: trimmed };
};

export const resolveTransferEditReceivingCenter = (
  value?: string,
  otherValue?: string
): { receivingCenter: ReceivingCenterSelection; receivingCenterOther: string } => {
  const trimmed = value?.trim() ?? '';
  if (!trimmed) {
    return { receivingCenter: '', receivingCenterOther: '' };
  }
  if (trimmed === RECEIVING_CENTER_OTHER || trimmed === RECEIVING_CENTER_EXTRASYSTEM) {
    return {
      receivingCenter: trimmed,
      receivingCenterOther: otherValue?.trim() ?? '',
    };
  }
  if (isReceivingCenter(trimmed)) {
    return { receivingCenter: trimmed, receivingCenterOther: '' };
  }
  return { receivingCenter: RECEIVING_CENTER_OTHER, receivingCenterOther: trimmed };
};
