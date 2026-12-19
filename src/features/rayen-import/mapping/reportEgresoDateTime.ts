/**
 * Bulk-report cells from Gestión de Camas, read on the clock each one was written with.
 *
 * Bulk cells have no zone: they print the wall clock of the stored discharge. Measured on
 * 2026-11-04 against each episode's offset-bearing `endPeriod`: every cell from 2026-08-01 to
 * 2026-09-22 was mainland time (142/142) and every cell from 2026-09-24 to 2026-11-04 is Rapa Nui
 * time (97/97, e.g. the 11:55 discharge the responsible confirmed). No discharge fell on 09-23.
 * July 2026 was mixed (24 mainland, 20 Rapa Nui), as Eloísa's own stored offsets were.
 * Exact episode API/PDF evidence still supplies the confirmed clock; this is its fallback.
 * Never pass a local per-episode API clock here: use encounterWallClockInRapaNui before assigning
 * its census day.
 */

import { resolveClinicalDayForDateTime } from '@/utils/clinicalDayAdmissionUtils';
import { mainlandWallClockInstant } from '@/utils/clinicalTimeFormat';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';
import { buildSortableLocalTimestamp } from '@/utils/strictIsoInstant';

export interface StatisticalEgresoStamp {
  /** HHR clinical census day (YYYY-MM-DD), after the 08:00/09:00 handoff rule. */
  iso: string;
  /** Rapa Nui calendar day before assigning the event to its nursing census. */
  calendarIso: string;
  /** Official statistical egreso time (HH:MM). */
  hhmm: string;
  /** Normalized official datetime (DD-MM-YYYY HH:MM). */
  text: string;
}

const pad2 = (value: number): string => String(value).padStart(2, '0');

/** First calendar day whose bulk cells Gestión de Camas prints on the Rapa Nui clock. */
const RAPA_NUI_CELLS_FROM = '2026-09-23';

const egresoStamp = (calendarIso: string, hhmm: string): StatisticalEgresoStamp => {
  const [year, month, day] = calendarIso.split('-');
  return {
    iso: resolveClinicalDayForDateTime(calendarIso, hhmm) ?? calendarIso,
    calendarIso,
    hhmm,
    text: `${day}-${month}-${year} ${hhmm}`,
  };
};

const stampFromInstant = (date: Date): StatisticalEgresoStamp | null => {
  if (Number.isNaN(date.getTime())) return null;
  const { iso, hhmm } = calendarStampInClinicalTimeZone(date);
  return egresoStamp(iso, hhmm);
};

export const parseStatisticalEgresoStamp = (fechaEgreso: string): StatisticalEgresoStamp | null => {
  const match = (fechaEgreso || '')
    .trim()
    .match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})[\sT]+(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const [, dd, mm, yyyy, hh, mi] = match;
  const day = Number(dd);
  const month = Number(mm);
  const year = Number(yyyy);
  const hour = Number(hh);
  const minute = Number(mi);
  const calendarProbe = new Date(Date.UTC(year, month - 1, day));
  const isValid =
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    hour >= 0 &&
    hour <= 23 &&
    minute >= 0 &&
    minute <= 59 &&
    calendarProbe.getUTCFullYear() === year &&
    calendarProbe.getUTCMonth() === month - 1 &&
    calendarProbe.getUTCDate() === day;
  if (!isValid) return null;

  const calendarIso = `${year}-${pad2(month)}-${pad2(day)}`;
  if (calendarIso < RAPA_NUI_CELLS_FROM) {
    const wall = Date.UTC(year, month - 1, day, hour, minute);
    return stampFromInstant(new Date(mainlandWallClockInstant(wall)));
  }
  return egresoStamp(calendarIso, `${pad2(hour)}:${pad2(minute)}`);
};

/**
 * Converts an API timestamp carrying an explicit offset/UTC marker into the Rapa Nui census zone.
 * Accepts what `Date` reads (any case, space or `T`, compact offset), except an impossible
 * calendar day, which `Date` would roll over (30 February → 2 March): that egreso stays unconfirmed.
 */
export const parseStatisticalEgresoInstant = (value: string): StatisticalEgresoStamp | null => {
  const normalized = (value || '').trim();
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized)) return null;
  // Year, month and day as integers, so `6`, `06` and `006` are all day 6, as `Date` reads them.
  const day = /^(\d+)-(\d+)-(\d+)/.exec(normalized);
  if (day && !buildSortableLocalTimestamp(Number(day[1]), Number(day[2]), Number(day[3])))
    return null;
  return stampFromInstant(new Date(normalized));
};

/**
 * The official calendar day carried with a census day and time, or undefined when it is missing or
 * does not belong to that census shift. Without it, only the census day and time are known, and
 * the 08:00–09:00 overlap before a weekend or holiday maps two calendar days to the same pair.
 */
export const officialCalendarDay = (
  correctedDay: string | undefined,
  correctedTime: string | undefined,
  calendarDay: unknown
): string | undefined => {
  // Only a text YYYY-MM-DD counts; any other value (a list, a number, null) is absent.
  if (typeof calendarDay !== 'string') return undefined;
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(calendarDay);
  return day &&
    buildSortableLocalTimestamp(Number(day[1]), Number(day[2]), Number(day[3])) &&
    /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(correctedTime ?? '') &&
    resolveClinicalDayForDateTime(calendarDay, correctedTime) === correctedDay
    ? calendarDay
    : undefined;
};

/** The official egreso as a row carries it: census day, Rapa Nui calendar day and time. */
export interface CorrectedEgresoFields {
  correctedDay?: string;
  correctedCalendarDay?: string;
  correctedTime?: string;
}

/** Builds the row fields from the official Rapa Nui calendar day and time of the egreso. */
export const correctedEgresoFields = (calendarIso: string, hhmm: string): CorrectedEgresoFields => {
  const correctedDay = resolveClinicalDayForDateTime(calendarIso, hhmm);
  const correctedCalendarDay = officialCalendarDay(correctedDay, hhmm, calendarIso);
  return {
    correctedDay,
    correctedTime: hhmm,
    ...(correctedCalendarDay && { correctedCalendarDay }),
  };
};
