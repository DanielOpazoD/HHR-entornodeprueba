import type { MovementFields } from '@/domain/censusActionContracts';
import {
  DISCHARGE_TYPE_OTHER,
  EVACUATION_METHOD_AEROCARDAL,
  EVACUATION_METHOD_OTHER,
  RECEIVING_CENTER_EXTRASYSTEM,
  RECEIVING_CENTER_OTHER,
  DischargeStatus,
  EvacuationMethodSelection,
  ReceivingCenterSelection,
} from '@/constants/clinicalMovementConstants';
import { TimeSchema } from '@/features/census/domain/inputSchemas';

export type CensusActionValidationError =
  | { code: 'INVALID_TIME_FORMAT'; field: 'time'; message: string }
  | { code: 'DISCHARGE_TYPE_OTHER_REQUIRED'; field: 'typeOther'; message: string }
  | {
      code: 'TRANSFER_EVACUATION_METHOD_REQUIRED';
      field: 'evacuationMethod';
      message: string;
    }
  | {
      code: 'TRANSFER_RECEIVING_CENTER_REQUIRED';
      field: 'receivingCenter';
      message: string;
    }
  | {
      code: 'TRANSFER_RECEIVING_CENTER_OTHER_REQUIRED';
      field: 'receivingCenterOther';
      message: string;
    }
  | {
      code: 'TRANSFER_EVACUATION_METHOD_OTHER_REQUIRED';
      field: 'evacuationMethodOther';
      message: string;
    }
  | { code: 'TRANSFER_ESCORT_REQUIRED'; field: 'transferEscort'; message: string };

export type CensusActionValidationErrorCode = CensusActionValidationError['code'];

interface DischargeValidationInput {
  status: DischargeStatus;
  type?: string;
  typeOther?: string;
  time: string;
}

interface TransferValidationInput {
  evacuationMethod: EvacuationMethodSelection;
  evacuationMethodOther?: string;
  receivingCenter: ReceivingCenterSelection;
  receivingCenterOther?: string;
  transferEscort?: string;
  time: string;
}

const validateMovementTime = (time: string): CensusActionValidationError[] => {
  const result = TimeSchema.safeParse(time);
  if (result.success) return [];
  return [
    {
      code: 'INVALID_TIME_FORMAT',
      field: 'time',
      message: result.error.issues[0]?.message || 'Formato de hora inválido. Use HH:mm (24h).',
    },
  ];
};

export const normalizeOptionalText = (value?: string): string | undefined =>
  value?.trim() || undefined;

export const resolveMovementFields = (
  state: MovementFields,
  data: MovementFields | undefined,
  nowTime: string
) => ({
  time: normalizeOptionalText(data?.time) || normalizeOptionalText(state.time) || nowTime,
  movementDate:
    normalizeOptionalText(data?.movementDate) || normalizeOptionalText(state.movementDate),
  // An explicitly cleared diagnosis must not be restored from the modal.
  diagnosis: normalizeOptionalText(
    data?.diagnosis === undefined ? state.diagnosis : data.diagnosis
  ),
});

export const validateDischargeExecutionInput = ({
  status,
  type,
  typeOther,
  time,
}: DischargeValidationInput): CensusActionValidationError[] => {
  const errors = validateMovementTime(time);

  if (
    status === 'Vivo' &&
    normalizeOptionalText(type) === DISCHARGE_TYPE_OTHER &&
    !normalizeOptionalText(typeOther)
  ) {
    errors.push({
      code: 'DISCHARGE_TYPE_OTHER_REQUIRED',
      field: 'typeOther',
      message: 'Debe especificar el detalle cuando el tipo de alta es "Otra".',
    });
  }

  return errors;
};

export const validateTransferExecutionInput = ({
  evacuationMethod,
  evacuationMethodOther,
  receivingCenter,
  receivingCenterOther,
  transferEscort,
  time,
}: TransferValidationInput): CensusActionValidationError[] => {
  const errors = validateMovementTime(time);

  if (!normalizeOptionalText(evacuationMethod)) {
    errors.push({
      code: 'TRANSFER_EVACUATION_METHOD_REQUIRED',
      field: 'evacuationMethod',
      message: 'Debe seleccionar un medio de evacuación.',
    });
  } else if (
    evacuationMethod === EVACUATION_METHOD_OTHER &&
    !normalizeOptionalText(evacuationMethodOther)
  ) {
    errors.push({
      code: 'TRANSFER_EVACUATION_METHOD_OTHER_REQUIRED',
      field: 'evacuationMethodOther',
      message: 'Debe especificar el método cuando selecciona "Otro".',
    });
  }

  if (!normalizeOptionalText(receivingCenter)) {
    errors.push({
      code: 'TRANSFER_RECEIVING_CENTER_REQUIRED',
      field: 'receivingCenter',
      message: 'Debe seleccionar un centro receptor.',
    });
  } else if (
    (receivingCenter === RECEIVING_CENTER_OTHER ||
      receivingCenter === RECEIVING_CENTER_EXTRASYSTEM) &&
    !normalizeOptionalText(receivingCenterOther)
  ) {
    errors.push({
      code: 'TRANSFER_RECEIVING_CENTER_OTHER_REQUIRED',
      field: 'receivingCenterOther',
      message: 'Debe especificar el centro receptor seleccionado.',
    });
  }

  if (
    normalizeOptionalText(evacuationMethod) &&
    evacuationMethod !== EVACUATION_METHOD_AEROCARDAL &&
    !normalizeOptionalText(transferEscort)
  ) {
    errors.push({
      code: 'TRANSFER_ESCORT_REQUIRED',
      field: 'transferEscort',
      message: 'Debe indicar acompañante para registrar el traslado.',
    });
  }

  return errors;
};
