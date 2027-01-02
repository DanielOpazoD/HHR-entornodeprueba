import { useCallback } from 'react';
import {
  DISCHARGE_TYPE_OTHER,
  DEFAULT_DISCHARGE_TYPE,
  type DischargeStatus,
} from '@/constants/clinicalMovementConstants';
import type { DischargeType } from '@/types/domain/movements';
import { validateDischargeExecutionInput } from '@/features/census/domain/censusActionValidation';
import type { DischargeModalConfirmPayload, DischargeTarget } from '@/types/movements';
import {
  resolveEditedMovementDateTimeValidationError,
  resolveMovementDateForRecordShift,
  resolveMovementDateTimeBounds,
} from '@/features/census/controllers/clinicalShiftCalendarController';
import { resolveValidHourMinuteOrFallback } from '@/features/census/controllers/patientMovementCreationSharedController';
import { useLatestRef } from '@/hooks/useLatestRef';
import { useModalFormFlow } from '@/features/census/hooks/useModalFormFlow';

export interface DischargeModalFieldErrors {
  time?: string;
  other?: string;
  dateTime?: string;
}

interface BuildInitialDischargeFormStateParams {
  recordDate: string;
  initialMovementDate?: string;
  initialType?: string;
  initialOtherDetails?: string;
  initialTime?: string;
  defaultTime: string;
  dischargeTarget: DischargeTarget;
}

export interface DischargeModalFormState {
  dischargeType: DischargeType;
  otherDetails: string;
  dischargeTime: string;
  movementDate: string;
  localTarget: DischargeTarget;
}

interface BuildDischargeConfirmPayloadParams {
  status: DischargeStatus;
  dischargeType: DischargeType;
  otherDetails: string;
  dischargeTime: string;
  movementDate?: string;
  hasClinicalCrib?: boolean;
  localTarget: DischargeTarget;
  diagnosis?: string;
}

export type DischargeConfirmPayload = DischargeModalConfirmPayload;

export const buildInitialDischargeFormState = ({
  recordDate,
  initialMovementDate,
  initialType,
  initialOtherDetails,
  initialTime,
  defaultTime,
  dischargeTarget,
}: BuildInitialDischargeFormStateParams): DischargeModalFormState => ({
  dischargeType: (initialType as DischargeType) || DEFAULT_DISCHARGE_TYPE,
  otherDetails: initialOtherDetails || '',
  dischargeTime: resolveValidHourMinuteOrFallback(initialTime, defaultTime),
  movementDate: resolveMovementDateForRecordShift(recordDate, initialMovementDate, initialTime),
  localTarget: dischargeTarget,
});

export const mapDischargeValidationErrors = (
  status: DischargeStatus,
  dischargeType: DischargeType,
  otherDetails: string,
  dischargeTime: string
): DischargeModalFieldErrors => {
  const fieldErrors: DischargeModalFieldErrors = {};
  const validationErrors = validateDischargeExecutionInput({
    status,
    type: status === 'Vivo' ? dischargeType : undefined,
    typeOther: otherDetails,
    time: dischargeTime,
  });

  validationErrors.forEach(validationError => {
    if (validationError.field === 'time') {
      fieldErrors.time = validationError.message;
    }
    if (validationError.field === 'typeOther') {
      fieldErrors.other = validationError.message;
    }
  });

  return fieldErrors;
};

export const buildDischargeConfirmPayload = ({
  status,
  dischargeType,
  otherDetails,
  dischargeTime,
  movementDate,
  hasClinicalCrib,
  localTarget,
  diagnosis,
}: BuildDischargeConfirmPayloadParams): DischargeConfirmPayload => ({
  status,
  type: status === 'Vivo' ? dischargeType : undefined,
  typeOther: status === 'Vivo' && dischargeType === DISCHARGE_TYPE_OTHER ? otherDetails : undefined,
  time: dischargeTime,
  movementDate,
  dischargeTarget: hasClinicalCrib ? localTarget : undefined,
  diagnosis,
});

export const shouldShowMotherStatus = (target: DischargeTarget): boolean =>
  target === 'mother' || target === 'both';

export const shouldShowBabyStatus = (target: DischargeTarget, hasClinicalCrib?: boolean): boolean =>
  (target === 'baby' || target === 'both') && Boolean(hasClinicalCrib);

interface UseDischargeModalFormParams {
  isOpen: boolean;
  status: DischargeStatus;
  recordDate: string;
  includeMovementDate: boolean;
  initialMovementDate?: string;
  initialType?: string;
  initialOtherDetails?: string;
  initialTime?: string;
  dischargeTarget: DischargeTarget;
  initialDiagnosis?: string;
  hasClinicalCrib?: boolean;
  resolveDefaultTime: () => string;
  onConfirm: (payload: DischargeModalConfirmPayload) => void;
}

interface UseDischargeModalFormResult {
  dischargeType: DischargeType;
  otherDetails: string;
  dischargeDate: string;
  dischargeTime: string;
  movementBounds: ReturnType<typeof resolveMovementDateTimeBounds>;
  localTarget: DischargeTarget;
  diagnosis: string;
  errors: DischargeModalFieldErrors;
  setDischargeType: (nextType: DischargeType) => void;
  setOtherDetails: (nextDetails: string) => void;
  setDischargeDate: (nextDate: string) => void;
  setDischargeTime: (nextTime: string) => void;
  setLocalTarget: (nextTarget: DischargeTarget) => void;
  setDiagnosis: (nextDiagnosis: string) => void;
  submit: () => boolean;
}

interface DischargeModalLocalFormState {
  dischargeType: DischargeType;
  otherDetails: string;
  dischargeDate: string;
  dischargeTime: string;
  localTarget: DischargeTarget;
  diagnosis: string;
}

export const useDischargeModalForm = ({
  isOpen,
  status,
  recordDate,
  includeMovementDate,
  initialMovementDate,
  initialType,
  initialOtherDetails,
  initialTime,
  dischargeTarget,
  initialDiagnosis,
  hasClinicalCrib,
  resolveDefaultTime,
  onConfirm,
}: UseDischargeModalFormParams): UseDischargeModalFormResult => {
  const resolveDefaultTimeRef = useLatestRef(resolveDefaultTime);
  const movementBounds = resolveMovementDateTimeBounds(recordDate);

  const resolveInitialState = useCallback((): DischargeModalLocalFormState => {
    const initialState = buildInitialDischargeFormState({
      recordDate,
      initialMovementDate,
      initialType,
      initialOtherDetails,
      initialTime,
      defaultTime: resolveDefaultTimeRef.current(),
      dischargeTarget,
    });
    return {
      dischargeType: initialState.dischargeType,
      otherDetails: initialState.otherDetails,
      dischargeDate: initialState.movementDate,
      dischargeTime: initialState.dischargeTime,
      localTarget: initialState.localTarget,
      diagnosis: initialDiagnosis || '',
    };
  }, [
    dischargeTarget,
    initialMovementDate,
    initialOtherDetails,
    initialTime,
    initialType,
    initialDiagnosis,
    recordDate,
    resolveDefaultTimeRef,
  ]);

  const createInitialErrors = useCallback((): DischargeModalFieldErrors => ({}), []);

  const { formState, errors, setFormField, submit } = useModalFormFlow<
    DischargeModalLocalFormState,
    DischargeModalFieldErrors,
    DischargeModalConfirmPayload
  >({
    isOpen,
    resolveInitialState,
    createInitialErrors,
    validate: state => {
      const fieldErrors = mapDischargeValidationErrors(
        status,
        state.dischargeType,
        state.otherDetails,
        state.dischargeTime
      );

      if (includeMovementDate) {
        const dateTimeError = resolveEditedMovementDateTimeValidationError({
          recordDate,
          movementDate: state.dischargeDate,
          movementTime: state.dischargeTime,
        });
        if (dateTimeError) {
          fieldErrors.dateTime = dateTimeError;
        }
      }

      return fieldErrors;
    },
    buildPayload: state =>
      buildDischargeConfirmPayload({
        status,
        dischargeType: state.dischargeType,
        otherDetails: state.otherDetails,
        dischargeTime: state.dischargeTime,
        movementDate: includeMovementDate ? state.dischargeDate : undefined,
        hasClinicalCrib,
        localTarget: state.localTarget,
        diagnosis: includeMovementDate ? state.diagnosis : undefined,
      }),
    onConfirm,
  });

  const setDischargeType = useCallback(
    (nextType: DischargeType) => {
      setFormField('dischargeType', nextType, ['other']);
    },
    [setFormField]
  );

  const setOtherDetails = useCallback(
    (nextDetails: string) => {
      setFormField('otherDetails', nextDetails, ['other']);
    },
    [setFormField]
  );

  const setDischargeTime = useCallback(
    (nextTime: string) => {
      setFormField('dischargeTime', nextTime, ['time', 'dateTime']);
    },
    [setFormField]
  );

  const setDischargeDate = useCallback(
    (nextDate: string) => {
      setFormField('dischargeDate', nextDate, ['dateTime']);
    },
    [setFormField]
  );

  const setLocalTarget = useCallback(
    (nextTarget: DischargeTarget) => {
      setFormField('localTarget', nextTarget);
    },
    [setFormField]
  );

  const setDiagnosis = useCallback(
    (nextDiagnosis: string) => {
      setFormField('diagnosis', nextDiagnosis);
    },
    [setFormField]
  );

  return {
    dischargeType: formState.dischargeType,
    otherDetails: formState.otherDetails,
    dischargeDate: formState.dischargeDate,
    dischargeTime: formState.dischargeTime,
    movementBounds,
    localTarget: formState.localTarget,
    diagnosis: formState.diagnosis,
    errors,
    setDischargeType,
    setOtherDetails,
    setDischargeDate,
    setDischargeTime,
    setLocalTarget,
    setDiagnosis,
    submit,
  };
};
