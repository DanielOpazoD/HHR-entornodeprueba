/**
 * Periods, averages and out-of-range filter of the vital signs history. Pure: every instant is a
 * hospital wall-clock reading anchored in UTC, like the rows it receives.
 */
import type { VitalMeasure, VitalsHistoryRow } from './vitalSignsView';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';

const HOUR_MS = 3_600_000;

export type VitalsPeriod = 12 | 24 | 48 | 72 | 168 | 'all' | 'dates';

export const VITALS_PERIODS: ReadonlyArray<{ value: VitalsPeriod; label: string; name: string }> = [
  { value: 12, label: '12 h', name: 'las últimas 12 horas' },
  { value: 24, label: '24 h', name: 'las últimas 24 horas' },
  { value: 48, label: '48 h', name: 'las últimas 48 horas' },
  { value: 72, label: '72 h', name: 'las últimas 72 horas' },
  { value: 168, label: '7 d', name: 'los últimos 7 días' },
  { value: 'all', label: 'Todo', name: 'todo el historial' },
  { value: 'dates', label: 'Fechas', name: 'las fechas elegidas' },
];

export const DEFAULT_VITALS_PERIOD: VitalsPeriod = 168;

/** The periods that fit in the stay; «Todo» already covers a shorter one. */
export const vitalsPeriodsFor = (
  rows: readonly VitalsHistoryRow[],
  admissionDate: string | undefined,
  reference: number
): typeof VITALS_PERIODS => {
  const admitted = Date.parse(`${admissionDate}T00:00:00Z`) || rows.at(-1)?.at;
  const stay = admitted ? reference - admitted : Infinity;
  return VITALS_PERIODS.filter(
    ({ value }) => typeof value !== 'number' || value <= 24 || value * HOUR_MS <= stay
  );
};

/** "Últimas 24 horas": how a counted period is called at the start of a line. */
export const nameVitalsHours = (hours: number): string =>
  `Últim${hours === 168 ? 'os 7 días' : `as ${hours} horas`}`;

/** Inclusive calendar days, `YYYY-MM-DD`; an empty bound leaves that side open. */
export interface VitalsDateRange {
  from: string;
  to: string;
}

/**
 * Where "the last N hours" end: now on today's census, the close of the day on a past one. Without
 * a census day it is the newest reading, so the window is never empty.
 */
export const resolveVitalsReference = (
  rows: readonly VitalsHistoryRow[],
  censusDate: string | undefined,
  now: Date = new Date()
): number => {
  const dayClose = censusDate ? Date.parse(`${censusDate}T00:00:00Z`) + 24 * HOUR_MS : NaN;
  if (Number.isNaN(dayClose)) return Math.max(0, ...rows.map(row => row.at));
  const { iso, hhmm } = calendarStampInClinicalTimeZone(now);
  return Math.min(Date.parse(`${iso}T${hhmm}:00Z`), dayClose);
};

/** A reading newer than the reference stays in: no period may hide the latest measurement. */
export const filterVitalsPeriod = (
  rows: readonly VitalsHistoryRow[],
  period: VitalsPeriod,
  reference: number,
  dates: VitalsDateRange
): VitalsHistoryRow[] => {
  if (period === 'all') return [...rows];
  if (period === 'dates') {
    return rows.filter(
      row =>
        (!dates.from || row.recordedDate >= dates.from) &&
        (!dates.to || row.recordedDate <= dates.to)
    );
  }
  // Written as a negation so a reading with an unreadable date is shown, never dropped.
  return rows.filter(row => !(row.at < reference - period * HOUR_MS));
};

/** Time shown on the charts for a period; `rows` are the ones inside it, newest first. */
export const resolveVitalsSpan = (
  rows: readonly VitalsHistoryRow[],
  period: VitalsPeriod,
  reference: number
): [number, number] => {
  const newest = rows[0]?.at ?? reference;
  const oldest = rows.at(-1)?.at ?? reference;
  if (typeof period === 'number')
    return [reference - period * HOUR_MS, Math.max(reference, newest)];
  // Two hours of air, so a single control is not drawn on the edge.
  return [oldest - 2 * HOUR_MS, newest + 2 * HOUR_MS];
};

/** "hace 2 h 20 min"; empty once the day being read is closed or the clock makes no sense. */
export const describeVitalsAge = (at: number, censusDate: string | undefined, now = new Date()) => {
  const { iso, hhmm } = calendarStampInClinicalTimeZone(now);
  const minutes = Math.round((Date.parse(`${iso}T${hhmm}:00Z`) - at) / 60_000);
  if (!censusDate || !(minutes >= 0) || minutes >= 48 * 60) return '';
  if (Date.parse(`${iso}T${hhmm}:00Z`) >= Date.parse(`${censusDate}T00:00:00Z`) + 32 * HOUR_MS)
    return '';
  const hours = Math.floor(minutes / 60);
  return `hace ${[hours && `${hours} h`, (minutes % 60 || !hours) && `${minutes % 60} min`]
    .filter(Boolean)
    .join(' ')}`;
};

export const isAlteredRow = (row: VitalsHistoryRow): boolean =>
  Object.values(row.cells).some(cell => cell?.status === 'warn' || cell?.status === 'alert');

export interface VitalsSummary {
  count: number;
  mean: number;
  min: number;
  max: number;
}

/** Arithmetic mean and range of one measure; `null` when nobody recorded it in these rows. */
export const summarizeVitals = (
  rows: readonly VitalsHistoryRow[],
  measure: VitalMeasure
): VitalsSummary | null => {
  const values = rows
    .map(row => row.values[measure])
    .filter((value): value is number => value != null && Number.isFinite(value));
  if (values.length === 0) return null;
  return {
    count: values.length,
    mean: values.reduce((total, value) => total + value, 0) / values.length,
    min: Math.min(...values),
    max: Math.max(...values),
  };
};
