/** Hours of the day the views of the vital signs window are split into. Pure. */
import type { VitalsDayHours } from '@/services/storage/tableConfigDefaults';
import { addCalendarDays } from '@/utils/clinicalDateUtils';
import type { VitalsHistoryRow } from './vitalSignsView';

/** Until an admin chooses others; they only divide this window and do not decide the clinical day. */
export const DEFAULT_VITALS_DAY_HOURS: VitalsDayHours = { day: 8, night: 20 };

const hoursBetween = (first: number, last: number): number[] =>
  Array.from({ length: last - first + 1 }, (_, index) => first + index);
/** The day starts before noon and the night after it, so neither can be empty. */
export const VITALS_DAY_HOUR_OPTIONS: Record<keyof VitalsDayHours, readonly number[]> = {
  day: hoursBetween(0, 12),
  night: hoursBetween(13, 23),
};

export const resolveVitalsDayHours = (saved: VitalsDayHours | undefined): VitalsDayHours =>
  saved &&
  VITALS_DAY_HOUR_OPTIONS.day.includes(saved.day) &&
  VITALS_DAY_HOUR_OPTIONS.night.includes(saved.night)
    ? { day: saved.day, night: saved.night }
    : DEFAULT_VITALS_DAY_HOURS;

export type VitalsSplit = 'shift' | 'half' | 'quarters';
export const VITALS_SPLITS: ReadonlyArray<{ key: VitalsSplit; label: string }> = [
  { key: 'shift', label: 'Día/Noche' },
  { key: 'half', label: 'AM/PM' },
  { key: 'quarters', label: '6 horas' },
];

export interface VitalsSegment {
  key: string;
  label: string;
  /** Start and end hour; an end before the start crosses midnight. */
  from: number;
  to: number;
}

export const vitalsSegments = (split: VitalsSplit, { day, night }: VitalsDayHours) => {
  const segments: Record<VitalsSplit, VitalsSegment[]> = {
    shift: [
      { key: 'day', label: 'Día', from: day, to: night },
      { key: 'night', label: 'Noche', from: night, to: day },
    ],
    half: [
      { key: 'am', label: 'AM', from: 0, to: 12 },
      { key: 'pm', label: 'PM', from: 12, to: 24 },
    ],
    quarters: [
      { key: 'q1', label: 'Madrugada', from: 0, to: 6 },
      { key: 'q2', label: 'Mañana', from: 6, to: 12 },
      { key: 'q3', label: 'Tarde', from: 12, to: 18 },
      { key: 'q4', label: 'Noche', from: 18, to: 24 },
    ],
  };
  return segments[split];
};

export const showHour = (hour: number): string => `${String(hour).padStart(2, '0')}:00`;
/** "08:00–19:59" */
export const showSegmentHours = ({ from, to }: Pick<VitalsSegment, 'from' | 'to'>): string =>
  `${showHour(from)}–${String((to + 23) % 24).padStart(2, '0')}:59`;

const hourOf = (row: VitalsHistoryRow): number | null =>
  row.time ? Number(row.time.slice(0, 2)) : null;

/** A control without a time belongs to no segment; it still counts in the whole period. */
export const isInVitalsSegment = (row: VitalsHistoryRow, segment: VitalsSegment): boolean => {
  const hour = hourOf(row);
  if (hour === null) return false;
  return segment.from < segment.to
    ? hour >= segment.from && hour < segment.to
    : hour >= segment.from || hour < segment.to;
};

/** Day a control is listed under: the small hours of a night belong to the day it began. */
export const vitalsSegmentDay = (
  row: VitalsHistoryRow,
  segments: readonly VitalsSegment[]
): string => {
  const night = segments.find(segment => segment.from > segment.to);
  const hour = hourOf(row);
  if (!night || hour === null || hour >= night.to) return row.recordedDate;
  return addCalendarDays(row.recordedDate, -1);
};
