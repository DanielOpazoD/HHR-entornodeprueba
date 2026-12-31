import {
  DEFAULT_TRANSFER_ESCORT,
  EVACUATION_METHOD_COMMERCIAL,
  EVACUATION_METHOD_OTHER,
} from '@/constants/clinicalMovementConstants';
import type {
  EvacuationMethodSelection,
  ReceivingCenterSelection,
} from '@/constants/clinicalMovementConstants';
import { validateTransferExecutionInput } from '@/features/census/domain/censusActionValidation';
import { resolveEditedMovementDateTimeValidationError } from '@/features/census/controllers/clinicalShiftCalendarController';

export interface TransferModalFieldErrors {
  time?: string;
  evacuationMethod?: string;
  receivingCenter?: string;
  otherCenter?: string;
  otherEvacuation?: string;
  escort?: string;
  dateTime?: string;
}

interface BuildTransferValidationErrorsParams {
  recordDate: string;
  movementDate: string;
  evacuationMethod: EvacuationMethodSelection;
  evacuationMethodOther: string;
  receivingCenter: ReceivingCenterSelection;
  receivingCenterOther: string;
  transferEscort: string;
  transferTime: string;
}

interface ResolveTransferMethodChangeEffectsParams {
  nextMethod: string;
}

export interface TransferMethodChangeEffects {
  nextTransferEscort?: string;
  shouldClearEvacuationMethodOther: boolean;
}

export const buildTransferValidationErrors = ({
  recordDate,
  movementDate,
  transferTime,
  ...fields
}: BuildTransferValidationErrorsParams): TransferModalFieldErrors => {
  const fieldErrors: TransferModalFieldErrors = {};
  const validationErrors = validateTransferExecutionInput({ ...fields, time: transferTime });

  validationErrors.forEach(validationError => {
    if (validationError.field === 'time') {
      fieldErrors.time = validationError.message;
    }
    if (validationError.field === 'evacuationMethod') {
      fieldErrors.evacuationMethod = validationError.message;
    }
    if (validationError.field === 'receivingCenter') {
      fieldErrors.receivingCenter = validationError.message;
    }
    if (validationError.field === 'receivingCenterOther') {
      fieldErrors.otherCenter = validationError.message;
    }
    if (validationError.field === 'evacuationMethodOther') {
      fieldErrors.otherEvacuation = validationError.message;
    }
    if (validationError.field === 'transferEscort') {
      fieldErrors.escort = validationError.message;
    }
  });

  if (recordDate && movementDate) {
    const dateTimeError = resolveEditedMovementDateTimeValidationError({
      recordDate,
      movementDate,
      movementTime: transferTime,
    });
    if (dateTimeError) {
      fieldErrors.dateTime = dateTimeError;
    }
  }

  return fieldErrors;
};

export const resolveTransferMethodChangeEffects = ({
  nextMethod,
}: ResolveTransferMethodChangeEffectsParams): TransferMethodChangeEffects => ({
  nextTransferEscort:
    nextMethod === EVACUATION_METHOD_COMMERCIAL ? DEFAULT_TRANSFER_ESCORT : undefined,
  shouldClearEvacuationMethodOther: nextMethod !== EVACUATION_METHOD_OTHER,
});
