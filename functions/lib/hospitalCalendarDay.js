const HOSPITAL_TIME_ZONE = 'Pacific/Easter';

const hospitalDateTimeFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: HOSPITAL_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

const hospitalEvolutionTimestampFormatter = new Intl.DateTimeFormat('es-CL', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: HOSPITAL_TIME_ZONE,
  hourCycle: 'h23',
});

/**
 * Hospital calendar date (`YYYY-MM-DD`), clock time (`HH:MM`) and numeric h/m/s in `Pacific/Easter`.
 *
 * @param {Date | number} [instant]
 * @returns {{ date: string; time: string; hour: number; minute: number; second: number }}
 */
const hospitalDateTimeParts = (instant = new Date()) => {
  const parts = Object.fromEntries(
    hospitalDateTimeFormatter.formatToParts(instant).map(part => [part.type, part.value])
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
};

/**
 * @param {Date | number} [instant]
 * @returns {string}
 */
const hospitalCalendarDay = (instant = new Date()) => hospitalDateTimeParts(instant).date;

/**
 * @param {Date | number} [instant]
 * @returns {string}
 */
const formatHospitalEvolutionTimestamp = (instant = new Date()) =>
  hospitalEvolutionTimestampFormatter.format(instant);

// Rapa Nui midnight falls at 05:00 UTC in summer time and at 06:00 UTC in winter time.
const HOSPITAL_MIDNIGHT_UTC_HOURS = [5, 6];

/**
 * The instant a hospital calendar day (YYYY-MM-DD) starts, or NaN for a malformed day.
 *
 * @param {string} day
 * @returns {number}
 */
const hospitalDayStart = day => {
  const utcMidnight = Date.parse(`${day}T00:00:00.000Z`);
  if (!Number.isFinite(utcMidnight)) return NaN;
  return (
    HOSPITAL_MIDNIGHT_UTC_HOURS.map(hours => utcMidnight + hours * 3_600_000).find(
      instant => hospitalCalendarDay(new Date(instant)) === day
    ) ?? NaN
  );
};

/**
 * The one UTC-noon anchor of a YYYY-MM-DD day on the server: read it only with UTC getters, so
 * its date, weekday and month are that day's whatever the zone.
 *
 * @param {string} day
 * @returns {Date}
 */
const calendarDayAtUtcNoon = day => new Date(`${day}T12:00:00Z`);

/**
 * A real YYYY-MM-DD calendar day: 2026-02-30 and 2026-1-5 are not.
 *
 * @param {unknown} value
 * @returns {value is string}
 */
const isCalendarDay = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = calendarDayAtUtcNoon(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

/**
 * The calendar day `days` after (or before) `day`.
 *
 * @param {string} day
 * @param {number} days
 * @returns {string}
 */
const addCalendarDays = (day, days) => {
  const date = calendarDayAtUtcNoon(day);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

module.exports = {
  HOSPITAL_TIME_ZONE,
  addCalendarDays,
  calendarDayAtUtcNoon,
  formatHospitalEvolutionTimestamp,
  hospitalCalendarDay,
  hospitalDateTimeParts,
  hospitalDayStart,
  isCalendarDay,
};
