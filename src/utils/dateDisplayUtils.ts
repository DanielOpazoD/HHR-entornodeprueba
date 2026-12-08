import {
  CLINICAL_TIME_ZONE,
  readClinicalTimestamp,
  readClinicalTimestampParts,
} from './clinicalTimeZone';

export { readClinicalTimestamp };

export const formatDateDDMMYYYY = (isoDate?: string): string => {
  if (!isoDate) return '-';
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}-${parts[1]}-${parts[0]}`;
};

const CALENDAR_DATE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;

/**
 * Formats a `YYYY-MM-DD` calendar day with `Intl` options. The day is pinned to UTC noon and
 * rendered in UTC, so the label is the same on every device whatever its zone. Returns `null`
 * when the value is not a calendar date, so each caller keeps its own fallback.
 */
export const formatCalendarDate = (
  isoDate: string,
  options: Intl.DateTimeFormatOptions = {},
  locale = 'es-CL'
): string | null => {
  const match = CALENDAR_DATE.exec(isoDate);
  if (!match) return null;
  const [, year, month, day] = match.map(Number);
  if (year === undefined || month === undefined || day === undefined) return null;
  return new Date(Date.UTC(year, month - 1, day, 12)).toLocaleDateString(locale, {
    ...options,
    timeZone: 'UTC',
  });
};

const LONG_DATE_OPTIONS = {
  weekday: 'long',
  year: 'numeric',
  month: 'long',
  day: 'numeric',
} as const;

/**
 * Long Spanish date (`miércoles, 25 de diciembre de 2024`). A `YYYY-MM-DD` string is a
 * calendar day; a `Date` is an instant, read on the hospital clock.
 */
export const formatDateForDisplay = (value: Date | string): string =>
  typeof value === 'string'
    ? (formatCalendarDate(value, LONG_DATE_OPTIONS) ?? value)
    : value.toLocaleDateString('es-CL', { ...LONG_DATE_OPTIONS, timeZone: CLINICAL_TIME_ZONE });

/** Formats a timestamp string with `Intl` options on the hospital clock (24 h); `null` if not a date. */
export const formatTimestamp = (
  value: string,
  options: Intl.DateTimeFormatOptions,
  locale = 'es-CL'
): string | null => {
  const timestamp = readClinicalTimestampParts(value);
  if (!timestamp) return null;
  const includesTime =
    Object.keys(options).length === 0 ||
    options.hour !== undefined ||
    options.minute !== undefined ||
    options.second !== undefined ||
    options.timeStyle !== undefined;
  return timestamp.date.toLocaleString(locale, {
    ...(includesTime ? { hourCycle: 'h23' as const } : {}),
    ...options,
    timeZone: timestamp.timeZone,
  });
};

/**
 * Formats a timestamp as `dd-mm-aaaa hh:mm` (24 h) on the hospital clock, the one date-time format
 * of the app (e.g. `25-06-2026 16:30`). Returns the original input unchanged when it is not a
 * parseable date, matching the prescriptions/wound-care display contract.
 */
export const formatDateTimeCL = (isoDateTime: string): string => {
  const stamp = readClinicalTimestamp(isoDateTime);
  return stamp ? `${formatDateDDMMYYYY(stamp.iso)} ${stamp.hhmm}` : isoDateTime;
};
