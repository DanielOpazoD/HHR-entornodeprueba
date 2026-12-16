import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import { resolveMovementDateForRecordShift } from '@/features/census/controllers/clinicalShiftCalendarController';

export const MOVEMENT_TIME_FALLBACK = '--:--';

export const resolveMovementDisplayDate = resolveMovementDateForRecordShift;

export const resolveMovementDisplayDateLabel = (
  recordDate: string,
  movementDate?: string,
  movementTime?: string
): string => {
  const resolvedDate = resolveMovementDisplayDate(recordDate, movementDate, movementTime);
  if (!resolvedDate) return '-';
  return formatDateDDMMYYYY(resolvedDate);
};

export const resolveMovementDisplayTimeLabel = (movementTime?: string): string =>
  movementTime || MOVEMENT_TIME_FALLBACK;

export interface MovementDateTimeDisplayValue {
  timeLabel: string;
  dateLabel: string;
}

export const resolveMovementDateTimeDisplayValue = (
  recordDate: string,
  movementDate?: string,
  movementTime?: string
): MovementDateTimeDisplayValue => ({
  timeLabel: resolveMovementDisplayTimeLabel(movementTime),
  dateLabel: resolveMovementDisplayDateLabel(recordDate, movementDate, movementTime),
});
