/**
 * Fluid balance by time window: which part of the stay is read and how it is divided. Pure: every
 * instant is a hospital wall-clock reading anchored in UTC, like the vital signs rows.
 */
import type { VitalSignsProfile } from '@/constants/vitalSignsThresholds';
import type { FluidBalanceRecord } from '@/types/domain/patient';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';
import type { VitalsDayHours } from '@/services/storage/tableConfigDefaults';
import type { VitalsDateRange, VitalsPeriod } from './vitalsHistoryPeriod';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** The extension reads at most this many days in one request. */
export const MAX_FLUID_LOOKBACK_DAYS = 31;
/** Enough for "7 d" with its first stretch whole. */
const USUAL_LOOKBACK_DAYS = 8;

/** Hours of each stretch; 12 is day and night, whatever hours they start at. */
export type FluidGrouping = 1 | 6 | 12 | 24;
export const FLUID_GROUPINGS: ReadonlyArray<{ value: FluidGrouping; label: string }> = [
  { value: 1, label: '1 h' },
  { value: 6, label: '6 h' },
  { value: 12, label: 'Día/Noche' },
  { value: 24, label: '24 h' },
];

export interface FluidStretch {
  /** "01-01 Noche", "01-01 06–12 h"… the night belongs to the day it began. */
  name: string;
  /** Which half of its day, when stretches are day and night. */
  part?: 'day' | 'night';
  start: number;
  /** Oldest first. */
  records: FluidBalanceRecord[];
  /** `null` when nobody recorded that side: it is not the same as zero. */
  intake: number | null;
  output: number | null;
  urine: number | null;
  /** The part of `urine` inside what was read of Eloísa: only there its hours are known. */
  ratedUrine: number | null;
  /** Hours the diuresis of this stretch was collected in; `null` when too few to speak of a rate. */
  urineHours: number | null;
  net: number;
  /** Net of this stretch and every earlier one of the period. */
  accumulated: number;
  /**
   * The period or the reading covers only part of it, it has not finished yet, or nothing of it was
   * read in Eloísa.
   */
  state?: 'partial' | 'ongoing' | 'unread';
}

interface FluidPeriodInput {
  period: VitalsPeriod;
  dates: VitalsDateRange;
  censusDate: string;
  admissionDate?: string;
}

const midnight = (day: string | undefined): number => Date.parse(`${day}T00:00:00Z`);

/** The balance day of a census closes the next morning, when its night ends. */
export const balanceCloseOf = (censusDate: string, dayHours: VitalsDayHours): number =>
  midnight(censusDate) + DAY_MS + dayHours.day * HOUR_MS;

/** Days to ask Eloísa for. Only the whole stay or chosen dates need more than the usual week. */
export const resolveFluidLookback = ({
  period,
  dates,
  censusDate,
  admissionDate,
}: FluidPeriodInput): number => {
  if (typeof period === 'number') return USUAL_LOOKBACK_DAYS;
  const first = midnight(period === 'all' ? admissionDate : dates.from);
  const days = Math.round((midnight(censusDate) - first) / DAY_MS) + 1;
  // Without a readable first day, the longest read is the only one that hides nothing.
  const wanted = Number.isFinite(days) ? days : MAX_FLUID_LOOKBACK_DAYS;
  return Math.min(MAX_FLUID_LOOKBACK_DAYS, Math.max(USUAL_LOOKBACK_DAYS, wanted));
};

const sum = (records: readonly FluidBalanceRecord[]): number | null =>
  records.length ? records.reduce((total, record) => total + record.ml, 0) : null;
const sumSides = (records: readonly FluidBalanceRecord[]) => ({
  intake: sum(records.filter(record => record.kind === 'in')),
  output: sum(records.filter(record => record.kind === 'out')),
  urine: sum(records.filter(record => record.isUrine)),
});

const two = (value: number): string => String(value).padStart(2, '0');
export const fluidHour = (at: number): string =>
  `${two(new Date(at).getUTCHours())}:${two(new Date(at).getUTCMinutes())}`;
export const fluidDay = (at: number): string =>
  `${two(new Date(at).getUTCDate())}-${two(new Date(at).getUTCMonth() + 1)}`;

/** Where the stretch that holds an instant starts and ends, and how it is called. */
const stretchAt = (
  at: number,
  grouping: FluidGrouping,
  hours: VitalsDayHours
): Pick<FluidStretch, 'start' | 'name' | 'part'> & { end: number } => {
  if (grouping === 1 || grouping === 6) {
    const width = grouping * HOUR_MS;
    const start = Math.floor(at / width) * width;
    const from = new Date(start).getUTCHours();
    const name = grouping === 1 ? fluidHour(start) : `${two(from)}–${two(from + grouping)} h`;
    return { start, end: start + width, name: `${fluidDay(start)} ${name}` };
  }
  const opening = hours.day * HOUR_MS;
  const day = Math.floor((at - opening) / DAY_MS) * DAY_MS + opening;
  if (grouping === 24) return { start: day, end: day + DAY_MS, name: fluidDay(day) };
  const night = day + (hours.night - hours.day) * HOUR_MS;
  return at < night
    ? { start: day, end: night, name: `${fluidDay(day)} Día`, part: 'day' }
    : { start: night, end: day + DAY_MS, name: `${fluidDay(day)} Noche`, part: 'night' };
};

/** Volume per kind of intake or output, largest first. */
export const sumFluidsByName = (
  records: readonly FluidBalanceRecord[],
  kind: 'in' | 'out'
): Array<{ name: string; ml: number }> => {
  const totals = new Map<string, { name: string; ml: number }>();
  for (const record of records) {
    if (record.kind !== kind) continue;
    const key = record.name.toLocaleLowerCase('es-CL');
    const total = totals.get(key) ?? { name: record.name, ml: 0 };
    totals.set(key, { ...total, ml: total.ml + record.ml });
  }
  return [...totals.values()].sort((left, right) => right.ml - left.ml);
};

/** What was recorded: only with both sides there is a balance to speak of. */
export type FluidContent = 'balance' | 'urine' | 'output' | 'intake' | 'empty';

export interface FluidWindows {
  content: FluidContent;
  grouping: FluidGrouping;
  /** Groupings that make sense for the length of the period. */
  groupings: FluidGrouping[];
  /** Oldest first. */
  stretches: FluidStretch[];
  records: FluidBalanceRecord[];
  intake: number | null;
  output: number | null;
  urine: number | null;
  ratedUrine: number | null;
  /** Hours of the days with diuresis recorded: a day without any record is not a day without urine. */
  urineHours: number | null;
  /** `null` unless both sides were recorded: one of them alone is not a balance. */
  net: number | null;
  /** The period reaches further back than what was read. */
  cut: boolean;
  /** The balance day is still running and was just read. */
  isOpen: boolean;
  lastUrineAt: number | null;
}

export const buildFluidWindows = ({
  records,
  windowStart,
  period,
  dates,
  censusDate,
  admissionDate,
  grouping: wanted,
  dayHours,
  readUntil = Infinity,
  now = new Date(),
}: FluidPeriodInput & {
  /** Oldest first. */
  records: readonly FluidBalanceRecord[];
  /** First whole day read in Eloísa; `null` when nothing was. What was added in HHR is not cut by it. */
  windowStart: string | null;
  grouping: FluidGrouping;
  dayHours: VitalsDayHours;
  /** Saved records are known only until this hospital moment: the periods count back from it. */
  readUntil?: number;
  now?: Date;
}): FluidWindows => {
  const close = balanceCloseOf(censusDate, dayHours);
  const { iso, hhmm } = calendarStampInClinicalTimeZone(now);
  const current = Math.min(Date.parse(`${iso}T${hhmm}:00Z`), readUntil);
  const reference = Math.min(current, close);
  const readFrom = windowStart === null ? Infinity : midnight(windowStart);
  const isCovered = ({ at, manualId }: FluidBalanceRecord): boolean =>
    !manualId || (at >= readFrom && at <= readUntil);
  const firstManualFrom = (start: number): number =>
    records.find(record => record.manualId && record.at >= start)?.at ?? Infinity;

  const firstDay = midnight(period === 'dates' ? dates.from : admissionDate);
  const lastDay = period === 'dates' && dates.to ? midnight(dates.to) + DAY_MS : reference;
  const hours =
    typeof period === 'number'
      ? period
      : (Math.min(lastDay, reference) -
          Math.max(Math.min(readFrom, firstManualFrom(-Infinity)), firstDay || -Infinity)) /
        HOUR_MS;
  const groupings = FLUID_GROUPINGS.map(option => option.value).filter(value =>
    value === 1 ? hours <= 24 : value === 6 ? hours <= 168 : value === 24 ? hours >= 48 : true
  );
  const grouping = groupings.includes(wanted) ? wanted : wanted === 1 && hours <= 168 ? 6 : 12;
  const boundary = grouping >= 12 ? dayHours.day * HOUR_MS : 0;

  // Chosen dates follow the day being used: from its opening hour, or the calendar one.
  let from = reference - hours * HOUR_MS;
  let to = close;
  if (period === 'dates') {
    from = firstDay + boundary;
    to = Math.min(close, lastDay + (dates.to ? boundary : 0));
  } else if (period === 'all') {
    from = stretchAt(records[0]?.at ?? reference, grouping, dayHours).start;
  }
  if (!Number.isFinite(from)) from = readFrom;
  const cut =
    from < readFrom || (period === 'all' && Number.isFinite(firstDay) && firstDay < readFrom);
  // Days not read in Eloísa stay out, except from the first one with something added in HHR.
  const firstManual = firstManualFrom(from);
  const shownFrom = Number.isFinite(firstManual)
    ? Math.min(readFrom, stretchAt(firstManual, grouping, dayHours).start)
    : readFrom;
  from = Math.max(from, Number.isFinite(shownFrom) ? shownFrom : reference);

  // An hour typed slightly ahead of the clock stays in: no period may hide the latest entry.
  const inPeriod = records.filter(record => record.at >= from && record.at < to);
  const clock = Math.min(reference, to);
  const end = Math.max(clock, (inPeriod.at(-1)?.at ?? 0) + 1);

  // Diuresis counts from the period's start, or from the day or night in which its record began.
  const rated = inPeriod.filter(record => record.isUrine && isCovered(record));
  const coverFrom = Math.max(from, readFrom);
  const firstUrine = rated[0]?.at;
  const urineFrom =
    firstUrine === undefined ||
    records.some(record => record.isUrine && isCovered(record) && record.at < coverFrom)
      ? coverFrom
      : Math.max(coverFrom, stretchAt(firstUrine, 12, dayHours).start);
  const hoursOfUrine = (start: number, until: number): number =>
    rated.some(record => record.at >= start && record.at < until)
      ? Math.max(0, Math.min(until, clock) - Math.max(start, urineFrom)) / HOUR_MS
      : 0;
  const enough = (found: number): number | null => (found >= 1 ? found : null);
  let urineHours = 0;
  for (let day = stretchAt(from, 24, dayHours); day.start < end;) {
    urineHours += hoursOfUrine(day.start, day.end);
    day = stretchAt(day.end, 24, dayHours);
  }

  const isOpen = readUntil === Infinity && current < close;

  const stretches: FluidStretch[] = [];
  let accumulated = 0;
  for (let next = stretchAt(from, grouping, dayHours); next.start < end;) {
    const { start, end: until, name, part } = next;
    const within = inPeriod.filter(record => record.at >= start && record.at < until);
    const sides = sumSides(within);
    const net = (sides.intake ?? 0) - (sides.output ?? 0);
    accumulated += net;
    stretches.push({
      ...sides,
      name,
      part,
      start,
      ratedUrine: sum(within.filter(record => rated.includes(record))),
      records: within,
      urineHours: enough(hoursOfUrine(start, until)),
      net,
      accumulated,
      state:
        until <= readFrom || start >= readUntil
          ? 'unread'
          : start < coverFrom
            ? 'partial'
            : until <= end && until <= readUntil
              ? undefined
              : isOpen && to >= current
                ? 'ongoing'
                : 'partial',
    });
    next = stretchAt(until, grouping, dayHours);
  }
  const totals = sumSides(inPeriod);
  const { intake, output, urine } = totals;
  const balanced = intake !== null && output !== null;
  return {
    ...totals,
    content: balanced
      ? 'balance'
      : intake !== null
        ? 'intake'
        : output === null
          ? 'empty'
          : inPeriod.every(record => record.isUrine)
            ? 'urine'
            : 'output',
    grouping,
    groupings,
    // Nothing to read before the first record: those stretches would only make the table longer.
    stretches: stretches.slice(
      Math.max(
        0,
        stretches.findIndex(item => item.records.length)
      )
    ),
    records: inPeriod,
    ratedUrine: sum(rated),
    urineHours: urine === null ? null : enough(urineHours),
    net: balanced ? intake - output : null,
    cut,
    isOpen,
    lastUrineAt:
      records
        .filter(
          record =>
            record.isUrine && (record.manualId || record.at >= readFrom) && record.at < close
        )
        .at(-1)?.at ?? null,
  };
};

/**
 * Stretches as the table lists them: several in a row without records take a single line, apart from
 * the ones nobody read.
 */
export const foldEmptyStretches = (stretches: readonly FluidStretch[]): FluidStretch[][] => {
  const lines: FluidStretch[][] = [];
  for (const stretch of stretches) {
    const last = lines.at(-1);
    const isSame =
      last &&
      !stretch.records.length &&
      !last[0]!.records.length &&
      (stretch.state === 'unread') === (last[0]!.state === 'unread');
    if (isSame) last.push(stretch);
    else lines.push([stretch]);
  }
  return lines;
};

export const showMl = (value: number | null): string =>
  value === null ? '—' : value.toLocaleString('es-CL', { maximumFractionDigits: 0 });

export const showSignedMl = (value: number | null): string => {
  if (value === null) return '—';
  const rounded = Math.round(value);
  return `${rounded > 0 ? '+' : rounded < 0 ? '−' : ''}${showMl(Math.abs(rounded))}`;
};

const showRate = (value: number, digits: number): string =>
  value.toLocaleString('es-CL', { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** Diuresis per hour, and per kilogram when the weight is known; `—` without enough hours. */
export const describeUrineRate = (
  { ratedUrine, urineHours }: Pick<FluidStretch, 'ratedUrine' | 'urineHours'>,
  weightKg: number | null
): { perHour: string; perKg: string } => {
  if (ratedUrine === null || urineHours === null) return { perHour: '—', perKg: '—' };
  const perHour = ratedUrine / urineHours;
  return {
    perHour: showRate(perHour, 0),
    perKg: weightKg ? showRate(perHour / weightKg, perHour / weightKg < 0.1 ? 2 : 1) : '—',
  };
};

/**
 * Diuresis below which a patient is said to have oliguria, in ml/kg/h: 1 in the first year of life
 * and 0.5 afterwards. Without a known age there is nothing to compare with.
 */
export const urineReferenceFor = (profile: VitalSignsProfile): number | null =>
  profile === 'unknown' ? null : profile === 'newborn' || profile === 'infant' ? 1 : 0.5;

/** Kilograms as typed, with comma or point; `null` when it cannot be a person's weight. */
export const parseWeightKg = (text: string): number | null => {
  const clean = text.trim().replace(',', '.');
  const value = /^\d+(\.\d+)?$/.test(clean) ? Number(clean) : NaN;
  return value >= 0.3 && value <= 400 ? value : null;
};
