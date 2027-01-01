/** Hours of the day the pressure and glycaemia views are split into. Pure. */
import { addCalendarDays } from '@/utils/clinicalDateUtils';
import type { VitalsHistoryRow } from './vitalSignsView';

export type VitalsSplit = 'shift' | 'half' | 'quarters';

export interface VitalsSegment {
  key: string;
  label: string;
  hours: string;
  /** Start and end hour; an end before the start crosses midnight. */
  from: number;
  to: number;
}

// clinical-clock-allow shift-start-literal: fixed reading hours chosen for averages (08:00 and 20:00); they do not decide the clinical day.
export const VITALS_SPLITS: Record<VitalsSplit, { label: string; segments: VitalsSegment[] }> = {
  shift: {
    label: 'Día/Noche',
    segments: [
      { key: 'day', label: 'Día', hours: '08:00–19:59', from: 8, to: 20 },
      { key: 'night', label: 'Noche', hours: '20:00–07:59', from: 20, to: 8 },
    ],
  },
  half: {
    label: 'AM/PM',
    segments: [
      { key: 'am', label: 'AM', hours: '00:00–11:59', from: 0, to: 12 },
      { key: 'pm', label: 'PM', hours: '12:00–23:59', from: 12, to: 24 },
    ],
  },
  quarters: {
    label: '6 horas',
    segments: [
      { key: 'q1', label: 'Madrugada', hours: '00:00–05:59', from: 0, to: 6 },
      { key: 'q2', label: 'Mañana', hours: '06:00–11:59', from: 6, to: 12 },
      { key: 'q3', label: 'Tarde', hours: '12:00–17:59', from: 12, to: 18 },
      { key: 'q4', label: 'Noche', hours: '18:00–23:59', from: 18, to: 24 },
    ],
  },
};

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
export const vitalsSegmentDay = (row: VitalsHistoryRow, split: VitalsSplit): string => {
  const night = VITALS_SPLITS[split].segments.find(segment => segment.from > segment.to);
  const hour = hourOf(row);
  if (!night || hour === null || hour >= night.to) return row.recordedDate;
  return addCalendarDays(row.recordedDate, -1);
};
