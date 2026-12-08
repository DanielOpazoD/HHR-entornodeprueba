/**
 * Single source of truth for the hospital wall clock.
 *
 * Hospital Hanga Roa lives in Rapa Nui (`Pacific/Easter`, UTC-6/UTC-5), while most devices that
 * operate HHR are configured for mainland Chile (`America/Santiago`, UTC-4/UTC-3). Any "today"
 * derived from the browser clock can therefore be up to two hours ahead of the hospital, which
 * shifts the calendar day between 00:00 and 02:00 Santiago time and breaks every clinical rule
 * that compares a census date against "today" (shift rollover, admission limits, print dates,
 * synchronization windows). Every such derivation must go through this module.
 */
export const CLINICAL_TIME_ZONE = 'Pacific/Easter';

export interface ClinicalCalendarStamp {
  /** Calendar day in the hospital time zone, `YYYY-MM-DD`. */
  iso: string;
  /** Wall-clock time in the hospital time zone, `HH:mm` (24h). */
  hhmm: string;
}

const clinicalStampFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: CLINICAL_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Calendar day and wall-clock time of `now` as seen from the hospital. */
export const calendarStampInClinicalTimeZone = (now: Date = new Date()): ClinicalCalendarStamp => {
  const parts = clinicalStampFormatter.formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find(part => part.type === type)?.value ?? '';
  return {
    iso: `${value('year')}-${value('month')}-${value('day')}`,
    hhmm: `${value('hour')}:${value('minute')}`,
  };
};

/**
 * Hospital **calendar** date (`YYYY-MM-DD`, 00:00 rollover in `Pacific/Easter`), independent of
 * the device time zone. Use for calendar bounds, print stamps and retention cutoffs; for the
 * active **clinical shift day** (08:00 weekday / 09:00 weekend-holiday rollover), use
 * `resolveCurrentClinicalDay()` in `src/utils/clinicalDayAdmissionUtils.ts`.
 */
export const getClinicalCalendarDateISO = (now: Date = new Date()): string =>
  calendarStampInClinicalTimeZone(now).iso;

/** Wall-clock `DD-MM-YYYY<separator>HH:mm` for `now` in the hospital time zone (`Pacific/Easter`). */
export const formatClinicalDayMonthYearClock = (
  now: Date = new Date(),
  separator = ' '
): string => {
  const { iso, hhmm } = calendarStampInClinicalTimeZone(now);
  const [year = '', month = '', day = ''] = iso.split('-');
  return `${day}-${month}-${year}${separator}${hhmm}`;
};

const ZONE_LESS_DATE_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;

/**
 * Reads a timestamp string the way the hospital does, whatever the device zone. An ISO
 * instant (`Z` or an offset) is read on the hospital clock. A zone-less
 * `YYYY-MM-DDTHH:mm[:ss]` (Rayen, `datetime-local` inputs) is already a hospital wall-clock
 * reading, so it is kept as written: it is anchored in UTC and must be shown in UTC.
 */
export const readClinicalTimestampParts = (
  value: string
): { date: Date; timeZone: string } | null => {
  const isWallClock = ZONE_LESS_DATE_TIME.test(value);
  const date = new Date(isWallClock ? `${value.replace(' ', 'T')}Z` : value);
  if (Number.isNaN(date.getTime())) return null;
  return { date, timeZone: isWallClock ? 'UTC' : CLINICAL_TIME_ZONE };
};

/**
 * Hospital calendar day (`YYYY-MM-DD`) and wall-clock time (`HH:mm`) of a timestamp string
 * (ISO instant with `Z`/offset or zone-less hospital wall-clock `YYYY-MM-DDTHH:mm[:ss]`);
 * returns `null` when `value` is not a valid timestamp.
 */
export const readClinicalTimestamp = (value: string): ClinicalCalendarStamp | null => {
  const timestamp = readClinicalTimestampParts(value);
  if (!timestamp) return null;
  if (timestamp.timeZone === CLINICAL_TIME_ZONE) {
    return calendarStampInClinicalTimeZone(timestamp.date);
  }
  const wallClock = timestamp.date.toISOString();
  // clinical-clock-allow instant-calendar-slice: readClinicalTimestampParts already classified this value as unzoned hospital wall time, encoded in UTC.
  return { iso: wallClock.slice(0, 10), hhmm: wallClock.slice(11, 16) };
};
