/**
 * Hospital-clock formatting and day arithmetic for screens and reports (DD-MM-YYYY, HH:mm).
 * Kept apart from `clinicalTimeZone.ts`, which is also bundled into the server CUDYR parser.
 */
import { CLINICAL_TIME_ZONE, getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';

const wallClock = (timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

const clinicalSecondsFormatter = wallClock(CLINICAL_TIME_ZONE);
const mainland = wallClock('America/Santiago');

/** Read wall time as UTC for offset arithmetic only. */
const wallClockAsUtc = (clock: Intl.DateTimeFormat, epochMs: number): number => {
  const parts = clock.formatToParts(epochMs);
  const value = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find(part => part.type === type)?.value ?? 0);
  return Date.UTC(
    value('year'),
    value('month') - 1,
    value('day'),
    value('hour'),
    value('minute'),
    value('second')
  );
};

// Two passes account for a change of offset between the wall time and the first estimate.
const instantFromWallClock = (clock: Intl.DateTimeFormat, target: number): number => {
  if (!Number.isFinite(target)) return NaN;
  let instant = target;
  for (let pass = 0; pass < 2; pass++) instant += target - wallClockAsUtc(clock, instant);
  return instant;
};

/** Only for offset-free mainland fields. The input is their local date and time encoded with Date.UTC. */
export const mainlandWallClockInstant = (wallMs: number): number =>
  instantFromWallClock(mainland, wallMs);

/** Instant at which the hospital calendar day `YYYY-MM-DD` starts (00:00 in Rapa Nui). */
export const clinicalDayStartEpochMs = (dateIso: string): number => {
  const [year = Number.NaN, month = Number.NaN, day = Number.NaN] = dateIso.split('-').map(Number);
  const wallMidnight = Date.UTC(year, month - 1, day);
  return instantFromWallClock(clinicalSecondsFormatter, wallMidnight);
};

/** Shifts a hospital calendar date by whole days. */
export const addClinicalDays = (dateIso: string, days: number): string => {
  const [year = Number.NaN, month = Number.NaN, day = Number.NaN] = dateIso.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
};

/** `DD-MM-YYYY` of an instant or of a `YYYY-MM-DD` hospital date. */
export const formatClinicalDayMonthYear = (value: number | string): string => {
  const iso = typeof value === 'number' ? getClinicalCalendarDateISO(new Date(value)) : value;
  const [year, month, day] = iso.split('-');
  return year && month && day ? `${day}-${month}-${year}` : iso;
};

/** `HH:mm` (or `HH:mm:ss`) of an instant on the hospital clock. */
export const formatClinicalClock = (epochMs: number, withSeconds = false): string => {
  const parts = clinicalSecondsFormatter.formatToParts(new Date(epochMs));
  const value = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find(part => part.type === type)?.value ?? '00';
  const clock = `${value('hour')}:${value('minute')}`;
  return withSeconds ? `${clock}:${value('second')}` : clock;
};

/** Sortable wall time of an instant on the hospital clock, including seconds. */
export const clinicalWallTimestamp = (instant: number): string | null => {
  const part = Object.fromEntries(
    clinicalSecondsFormatter.formatToParts(instant).map(item => [item.type, item.value])
  );
  if (part.year?.length !== 4) return null;
  return `${part.year}-${part.month}-${part.day}T${part.hour}:${part.minute}:${part.second}`;
};

// Absolute instants from queues and audit records. Keep the formatter across rows.
const shortInstant = new Intl.DateTimeFormat('es-CL', {
  timeZone: CLINICAL_TIME_ZONE,
  dateStyle: 'short',
  timeStyle: 'short',
  hourCycle: 'h23',
});
export const formatShortClinicalInstant = (value: string): string | null => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : shortInstant.format(date);
};
