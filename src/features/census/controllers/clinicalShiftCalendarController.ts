import {
  DEFAULT_SHIFT_SCHEDULE,
  getNextDay,
  parseTimeMinutes,
  resolveClinicalDayBounds,
} from '@/utils/clinicalDayUtils';
import {
  isValidIsoCalendarDate,
  isWithinMovementDateCorrectionWindow,
  MOVEMENT_DATE_CORRECTION_WINDOW_DAYS,
} from '@/domain/movements/movementExportDatePolicy';
import { calendarDateForMovement } from '@/utils/movementCalendarDate';

export const MOVEMENT_DATE_TIME_OUT_OF_RANGE_ERROR = 'Fecha/hora fuera de rango para el turno.';
export const MOVEMENT_DATE_INVALID_ERROR = 'Ingresa una fecha válida.';
export const MOVEMENT_DATE_WINDOW_ERROR = `La fecha editada debe estar dentro de ±${MOVEMENT_DATE_CORRECTION_WINDOW_DAYS} días del censo.`;

export interface MovementDateTimeBounds {
  minDate: string;
  maxDate: string;
  nextDay: string;
  nightEnd: string;
  nextDayMaxTime: string;
}

const minuteBefore = (minutes: number): string => {
  const last = Math.max(0, minutes - 1);
  return `${String(Math.floor(last / 60)).padStart(2, '0')}:${String(last % 60).padStart(2, '0')}`;
};

// Keep explicit dates, including official activity before a weekend shift change.
export const resolveMovementDateForRecordShift = (
  recordDate: string,
  movementDate?: string,
  movementTime?: string
): string => (recordDate ? movementDate || calendarDateForMovement(recordDate, movementTime) : '');

export const resolveMovementDateTimeBounds = (recordDate: string): MovementDateTimeBounds => {
  const { nextDay, nightEnd, nightEndMinutes } = recordDate
    ? resolveClinicalDayBounds(recordDate)
    : {
        nextDay: '',
        nightEnd: DEFAULT_SHIFT_SCHEDULE.nightEnd,
        nightEndMinutes: parseTimeMinutes(DEFAULT_SHIFT_SCHEDULE.nightEnd) ?? 0,
      };
  return {
    minDate: recordDate || '',
    maxDate: nextDay,
    nextDay,
    nightEnd,
    nextDayMaxTime: minuteBefore(nightEndMinutes),
  };
};

export const isMovementDateAllowed = (recordDate: string, movementDate: string): boolean => {
  if (!recordDate || !movementDate) return false;
  const nextDay = getNextDay(recordDate);
  return movementDate === recordDate || movementDate === nextDay;
};

export const isMovementDateTimeAllowed = (
  recordDate: string,
  movementDate: string,
  movementTime: string
): boolean => {
  if (!isMovementDateAllowed(recordDate, movementDate) || parseTimeMinutes(movementTime) === null)
    return false;
  return (
    movementDate === recordDate ||
    movementDate === calendarDateForMovement(recordDate, movementTime)
  );
};

export const resolveMovementTimeInputMax = ({
  dateValue,
  nextDay,
  nextDayMaxTime,
}: {
  dateValue: string;
  nextDay: string;
  nextDayMaxTime: string;
}): string | undefined => (Boolean(nextDay) && dateValue === nextDay ? nextDayMaxTime : undefined);

export const resolveMovementDateTimeValidationError = ({
  recordDate,
  movementDate,
  movementTime,
}: {
  recordDate: string;
  movementDate: string;
  movementTime: string;
}): string | undefined => {
  return movementTime && isMovementDateTimeAllowed(recordDate, movementDate, movementTime)
    ? undefined
    : MOVEMENT_DATE_TIME_OUT_OF_RANGE_ERROR;
};

/**
 * Validates an edited movement's date and time without locking it to the shift window,
 * allowing clinicians to correct movements within ±14 days of the owning census date
 * (matching the symmetric MINSAL reporting lookup window).
 */
export const resolveEditedMovementDateTimeValidationError = ({
  recordDate,
  movementDate,
  movementTime,
  allowEmptyTime = false,
}: {
  recordDate?: string;
  movementDate: string;
  movementTime?: string;
  allowEmptyTime?: boolean;
}): string | undefined => {
  if (!isValidIsoCalendarDate(movementDate)) {
    return MOVEMENT_DATE_INVALID_ERROR;
  }
  if (
    recordDate &&
    isValidIsoCalendarDate(recordDate) &&
    !isWithinMovementDateCorrectionWindow(recordDate, movementDate)
  ) {
    return MOVEMENT_DATE_WINDOW_ERROR;
  }
  const trimmedTime = movementTime?.trim() ?? '';
  if (!trimmedTime) {
    return allowEmptyTime ? undefined : MOVEMENT_DATE_TIME_OUT_OF_RANGE_ERROR;
  }
  return parseTimeMinutes(trimmedTime) === null ? MOVEMENT_DATE_TIME_OUT_OF_RANGE_ERROR : undefined;
};
