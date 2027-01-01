import { describe, expect, it } from 'vitest';
import { buildVitalsHistory } from '@/features/census/controllers/vitalSignsView';
import {
  filterVitalsPeriod,
  isAlteredRow,
  resolveVitalsReference,
  summarizeVitals,
} from '@/features/census/controllers/vitalsHistoryPeriod';
import { vitalSignDeviation } from '@/constants/vitalSignsThresholds';
import type { PatientVitalSigns } from '@/types/domain/vitalSigns';

const reading = (day: string, time: string, over: Partial<PatientVitalSigns> = {}) =>
  ({
    recordedDate: day,
    recordedAt: `${day.split('-').reverse().join('-')} ${time}`.trim(),
    systolic: null,
    diastolic: null,
    heartRate: 70,
    spo2: null,
    temperature: null,
    respiratoryRate: null,
    painEva: null,
    hgt: null,
    insulinUnits: null,
    insulinQuadrant: null,
    observations: null,
    author: '',
    authorRole: '',
    ...over,
  }) satisfies PatientVitalSigns;
const ANY_DATES = { from: '', to: '' };
const times = (rows: ReturnType<typeof buildVitalsHistory>) => rows.map(row => row.when);

describe('vital signs history periods', () => {
  const rows = buildVitalsHistory([
    reading('2026-11-02', '09:00'),
    reading('2026-11-01', '21:00'),
    reading('2026-11-01', '09:59'),
    reading('2026-10-27', '08:00'),
  ]);

  it('counts the last hours on the hospital clock for today, whatever the device zone', () => {
    // 15:00 UTC is 10:00 in Rapa Nui (UTC-5 in November).
    const now = resolveVitalsReference(rows, '2026-11-02', new Date('2026-11-02T15:00:00Z'));
    expect(times(filterVitalsPeriod(rows, 12, now, ANY_DATES))).toEqual(['02-11 09:00']);
    expect(times(filterVitalsPeriod(rows, 24, now, ANY_DATES))).toEqual([
      '02-11 09:00',
      '01-11 21:00',
    ]);
    expect(filterVitalsPeriod(rows, 168, now, ANY_DATES)).toHaveLength(4);
  });

  it('counts back from the close of the day on a past census', () => {
    const close = resolveVitalsReference(rows, '2026-11-01', new Date('2026-12-01T15:00:00Z'));
    expect(close).toBe(Date.parse('2026-11-02T00:00:00Z'));
  });

  it('never hides a reading newer than the reference, without a time or with a broken date', () => {
    const odd = buildVitalsHistory([
      reading('2026-11-02', '23:00'),
      reading('2026-11-02', ''),
      reading('sin fecha', '08:00'),
    ]);
    expect(filterVitalsPeriod(odd, 12, Date.parse('2026-11-02T10:00:00Z'), ANY_DATES)).toHaveLength(
      3
    );
  });

  it('takes both ends of a date range, and leaves an empty end open', () => {
    const range = (from: string, to: string) =>
      times(filterVitalsPeriod(rows, 'dates', 0, { from, to }));
    expect(range('2026-10-27', '2026-11-01')).toEqual([
      '01-11 21:00',
      '01-11 09:59',
      '27-10 08:00',
    ]);
    expect(range('2026-11-02', '')).toEqual(['02-11 09:00']);
  });
});

describe('vital signs summary and altered rows', () => {
  it('averages only what was recorded and keeps its range', () => {
    const rows = buildVitalsHistory([
      reading('2026-11-02', '09:00', { systolic: 120, diastolic: 80, temperature: 36.4 }),
      reading('2026-11-02', '08:00', { systolic: 150, diastolic: 90 }),
      reading('2026-11-02', '07:00'),
    ]);
    expect(summarizeVitals(rows, 'systolic')).toEqual({ count: 2, mean: 135, min: 120, max: 150 });
    expect(summarizeVitals(rows, 'temp')).toMatchObject({ count: 1, mean: 36.4 });
    expect(summarizeVitals(rows, 'hgt')).toBeNull();
  });

  it('marks as altered a value out of range for the age, never one without a range', () => {
    const fast = [reading('2026-11-02', '09:00', { heartRate: 140 })];
    expect(isAlteredRow(buildVitalsHistory(fast, 'adult')[0]!)).toBe(true);
    expect(isAlteredRow(buildVitalsHistory(fast, 'infant')[0]!)).toBe(false);
    expect(isAlteredRow(buildVitalsHistory(fast, 'unknown')[0]!)).toBe(false);
  });

  it.each([
    ['adult', 'pa', 85, 'low'],
    ['adult', 'pa', 190, 'high'],
    ['adult', 'pa', 120, null],
    ['adult', 'spo2', 88, 'low'],
    ['adult', 'eva', 8, 'high'],
    ['unknown', 'fc', 200, null],
  ] as const)('places %s %s %s on its side of the range', (profile, metric, value, side) => {
    expect(vitalSignDeviation(profile, metric, value)).toBe(side);
  });
});
