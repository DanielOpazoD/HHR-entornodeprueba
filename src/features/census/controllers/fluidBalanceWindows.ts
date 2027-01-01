/**
 * Fluid balance by time window: which part of the stay is read and how it is divided. Pure: every
 * instant is a hospital wall-clock reading anchored in UTC, like the vital signs rows.
 */
import type { FluidBalanceRecord } from '@/types/domain/patient';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';
import type { VitalsDateRange, VitalsPeriod } from './vitalsHistoryPeriod';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** The extension reads at most this many days in one request. */
export const MAX_FLUID_LOOKBACK_DAYS = 31;
/** Enough for "7 d" with its first stretch whole. */
const USUAL_LOOKBACK_DAYS = 8;
// clinical-clock-allow shift-start-literal: Eloísa's balance day starts at 08:00 every day, unlike the handoff shift.
export const BALANCE_DAY_START_HOUR = 8;

/** Hours of each stretch; 12 is day and night. */
export type FluidGrouping = 1 | 6 | 12 | 24;
export type FluidDayStart = 0 | typeof BALANCE_DAY_START_HOUR;
export const FLUID_DAY_STARTS: ReadonlyArray<{ value: FluidDayStart; label: string }> = [
  // clinical-clock-allow shift-start-literal: label of Eloísa's balance day, which starts at 08:00 every day.
  { value: BALANCE_DAY_START_HOUR, label: '08:00' },
  { value: 0, label: '00:00' },
];

export const FLUID_GROUPINGS: ReadonlyArray<{ value: FluidGrouping; label: string }> = [
  { value: 1, label: '1 h' },
  { value: 6, label: '6 h' },
  { value: 12, label: 'Día/Noche' },
  { value: 24, label: '24 h' },
];

export interface FluidStretch {
  start: number;
  /** Oldest first. */
  records: FluidBalanceRecord[];
  /** `null` when nobody recorded that side: it is not the same as zero. */
  intake: number | null;
  output: number | null;
  net: number;
  /** Net of this stretch and every earlier one of the period. */
  accumulated: number;
  /** The period covers only part of it, or it has not finished yet. */
  state?: 'partial' | 'ongoing';
}

interface FluidPeriodInput {
  period: VitalsPeriod;
  dates: VitalsDateRange;
  censusDate: string;
  admissionDate?: string;
}

const midnight = (day: string | undefined): number => Date.parse(`${day}T00:00:00Z`);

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

const sum = (records: readonly FluidBalanceRecord[], kind: 'in' | 'out'): number | null => {
  const found = records.filter(record => record.kind === kind);
  return found.length ? found.reduce((total, record) => total + record.ml, 0) : null;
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

export interface FluidWindows {
  grouping: FluidGrouping;
  /** Groupings that make sense for the length of the period. */
  groupings: FluidGrouping[];
  /** Oldest first. */
  stretches: FluidStretch[];
  records: FluidBalanceRecord[];
  intake: number | null;
  output: number | null;
  /** `null` unless both sides were recorded: one of them alone is not a balance. */
  net: number | null;
  /** The period reaches further back than what was read. */
  cut: boolean;
}

export const buildFluidWindows = ({
  records,
  windowStart,
  period,
  dates,
  censusDate,
  admissionDate,
  grouping: wanted,
  dayStart,
  now = new Date(),
}: FluidPeriodInput & {
  /** Oldest first. */
  records: readonly FluidBalanceRecord[];
  /** First whole day that was read. */
  windowStart: string;
  grouping: FluidGrouping;
  dayStart: FluidDayStart;
  now?: Date;
}): FluidWindows => {
  // The balance day of a census closes the next morning, when its night shift ends.
  const close = midnight(censusDate) + DAY_MS + BALANCE_DAY_START_HOUR * HOUR_MS;
  const { iso, hhmm } = calendarStampInClinicalTimeZone(now);
  const current = Date.parse(`${iso}T${hhmm}:00Z`);
  const reference = Math.min(current, close);
  const readFrom = midnight(windowStart);

  const firstDay = midnight(period === 'dates' ? dates.from : admissionDate);
  const lastDay = period === 'dates' && dates.to ? midnight(dates.to) + DAY_MS : reference;
  const hours =
    typeof period === 'number'
      ? period
      : (Math.min(lastDay, reference) - Math.max(readFrom, firstDay || readFrom)) / HOUR_MS;
  const groupings = FLUID_GROUPINGS.map(option => option.value).filter(value =>
    value === 1 ? hours <= 24 : value === 6 ? hours <= 168 : value === 24 ? hours >= 48 : true
  );
  const grouping = groupings.includes(wanted) ? wanted : wanted === 1 && hours <= 168 ? 6 : 12;
  const width = grouping * HOUR_MS;
  const boundary =
    (grouping === 24 ? dayStart : grouping === 12 ? BALANCE_DAY_START_HOUR : 0) * HOUR_MS;
  const floor = (at: number) => Math.floor((at - boundary) / width) * width + boundary;

  // Chosen dates follow the day being used: 08:00 to 07:59, or the calendar one.
  let from = reference - hours * HOUR_MS;
  let to = close;
  if (period === 'dates') {
    from = firstDay + boundary;
    to = Math.min(close, lastDay + (dates.to ? boundary : 0));
  } else if (period === 'all') {
    from = floor(records[0]?.at ?? reference);
  }
  if (!Number.isFinite(from)) from = readFrom;
  const cut =
    from < readFrom || (period === 'all' && Number.isFinite(firstDay) && firstDay < readFrom);
  from = Math.max(from, readFrom);

  // An hour typed slightly ahead of the clock stays in: no period may hide the latest entry.
  const inPeriod = records.filter(record => record.at >= from && record.at < to);
  const end = Math.max(Math.min(reference, to), (inPeriod.at(-1)?.at ?? 0) + 1);
  const stretches: FluidStretch[] = [];
  let accumulated = 0;
  for (let start = floor(from); start < end; start += width) {
    const within = inPeriod.filter(record => record.at >= start && record.at < start + width);
    const intake = sum(within, 'in');
    const output = sum(within, 'out');
    const net = (intake ?? 0) - (output ?? 0);
    accumulated += net;
    stretches.push({
      start,
      records: within,
      intake,
      output,
      net,
      accumulated,
      state:
        start < from
          ? 'partial'
          : start + width <= end
            ? undefined
            : current < close && to >= current
              ? 'ongoing'
              : 'partial',
    });
  }
  const intake = sum(inPeriod, 'in');
  const output = sum(inPeriod, 'out');
  return {
    grouping,
    groupings,
    stretches,
    records: inPeriod,
    intake,
    output,
    net: intake === null || output === null ? null : intake - output,
    cut,
  };
};

const two = (value: number): string => String(value).padStart(2, '0');
export const fluidHour = (at: number): string =>
  `${two(new Date(at).getUTCHours())}:${two(new Date(at).getUTCMinutes())}`;
export const fluidDay = (at: number): string =>
  `${two(new Date(at).getUTCDate())}-${two(new Date(at).getUTCMonth() + 1)}`;

/** "01-01 Noche", "01-01 06–12 h"… the night belongs to the day it began. */
export const describeFluidStretch = (
  { start }: Pick<FluidStretch, 'start'>,
  grouping: FluidGrouping
): string => {
  const day = fluidDay(start);
  if (grouping === 24) return day;
  if (grouping === 12)
    return `${day} ${new Date(start).getUTCHours() === BALANCE_DAY_START_HOUR ? 'Día' : 'Noche'}`;
  if (grouping === 1) return `${day} ${fluidHour(start)}`;
  const from = new Date(start).getUTCHours();
  return `${day} ${two(from)}–${two(from + grouping)} h`;
};

export const showMl = (value: number | null): string =>
  value === null ? '—' : value.toLocaleString('es-CL', { maximumFractionDigits: 0 });

export const showSignedMl = (value: number | null): string => {
  if (value === null) return '—';
  const rounded = Math.round(value);
  return `${rounded > 0 ? '+' : rounded < 0 ? '−' : ''}${showMl(Math.abs(rounded))}`;
};
