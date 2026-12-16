import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';

const padClockValue = (value: number): string => String(value).padStart(2, '0');

const buildWrappedDescendingOptions = (start: number, size: number): string[] =>
  Array.from({ length: size }, (_, offset) => padClockValue((start - offset + size) % size));

export const resolveAdmissionTimePickerModel = (now = new Date()) => {
  const [currentHour = 0, currentMinute = 0] = calendarStampInClinicalTimeZone(now)
    .hhmm.split(':')
    .map(Number);
  return {
    hourOptions: buildWrappedDescendingOptions(currentHour, 24),
    minuteOptions: buildWrappedDescendingOptions(currentMinute, 60),
  };
};
