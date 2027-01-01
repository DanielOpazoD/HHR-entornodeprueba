import { resolveAllowedAdmissionDates } from '@/domain/clinical-episode/admissionDatePolicy';
import { normalizeDateOnly } from '@/utils/clinicalDayUtils';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';

export interface AdmissionDateOption {
  value: string;
  label: string;
  isFallbackValue?: boolean;
}

const formatAdmissionDateOptionLabel = (value: string) => {
  const [year, month, day] = value.split('-');
  return `${day}-${month}-${year}`;
};

export const resolveAdmissionDateOptions = (
  recordDate: string,
  admissionDate?: string
): AdmissionDateOption[] => {
  const allowedDates = resolveAllowedAdmissionDates(recordDate);
  const options: AdmissionDateOption[] = allowedDates.map(value => ({
    value,
    label: formatAdmissionDateOptionLabel(value),
  }));

  const normalizedAdmissionDate = normalizeDateOnly(admissionDate);
  if (normalizedAdmissionDate && !allowedDates.includes(normalizedAdmissionDate)) {
    options.unshift({
      value: normalizedAdmissionDate,
      label: formatAdmissionDateOptionLabel(normalizedAdmissionDate),
      isFallbackValue: true,
    });
  }

  return options;
};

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
