import { describe, expect, it } from 'vitest';
import {
  buildFluidWindows,
  describeFluidStretch,
  resolveFluidLookback,
  showSignedMl,
  sumFluidsByName,
} from '@/features/census/controllers/fluidBalanceWindows';
import type { FluidBalanceRecord } from '@/types/domain/patient';

const record = (
  when: string,
  ml: number,
  name = 'Suero',
  kind: 'in' | 'out' = 'in'
): FluidBalanceRecord => ({
  key: `${when}-${name}`,
  at: Date.parse(`${when}:00Z`),
  kind,
  name,
  isUrine: name === 'Diuresis',
  ml,
});
const RECORDS = [
  record('2026-03-08T09:00', 100),
  record('2026-03-09T07:59', 40),
  record('2026-03-09T08:00', 200),
  record('2026-03-09T19:59', 50, 'Diuresis', 'out'),
  record('2026-03-09T20:00', 300),
  record('2026-03-10T02:00', 90, 'Vómito', 'out'),
  record('2026-03-10T09:00', 500),
  record('2026-03-11T07:59', 120, 'Diuresis', 'out'),
  record('2026-03-11T08:00', 999),
];
const NO_DATES = { from: '', to: '' };
/** The census of 2026-03-10 read later: its balance day closed on the 11th at 08:00. */
const closed = (over: Partial<Parameters<typeof buildFluidWindows>[0]> = {}) =>
  buildFluidWindows({
    records: RECORDS,
    windowStart: '2026-03-03',
    period: 48,
    dates: NO_DATES,
    censusDate: '2026-03-10',
    admissionDate: '2026-03-08',
    grouping: 12,
    dayStart: 8,
    now: new Date('2026-04-01T12:00:00Z'),
    ...over,
  });
const lines = (windows: ReturnType<typeof closed>) =>
  windows.stretches.map(item => [
    describeFluidStretch(item, windows.grouping),
    item.intake,
    item.output,
    item.accumulated,
  ]);

describe('fluid balance windows', () => {
  it('splits the closed census in day and night, each entry on its own side of the boundary', () => {
    const windows = closed();
    expect(lines(windows)).toEqual([
      ['09-03 Día', 200, 50, 150],
      ['09-03 Noche', 300, 90, 360],
      ['10-03 Día', 500, null, 860],
      ['10-03 Noche', null, 120, 740],
    ]);
    expect(windows.stretches.every(item => item.state === undefined)).toBe(true);
    expect([windows.intake, windows.output, windows.net]).toEqual([1000, 260, 740]);
  });

  it('counts the same volume however the period is grouped', () => {
    for (const grouping of [6, 12, 24] as const) {
      const windows = closed({ grouping });
      expect(windows.grouping).toBe(grouping);
      expect(windows.stretches.at(-1)?.accumulated).toBe(740);
      expect(windows.stretches.reduce((sum, item) => sum + item.records.length, 0)).toBe(6);
    }
  });

  it('starts the 24 hours at 08:00 or at midnight and marks the days it only covers in part', () => {
    expect(lines(closed({ grouping: 24 }))).toEqual([
      ['09-03', 500, 140, 360],
      ['10-03', 500, 120, 740],
    ]);
    const calendar = closed({ grouping: 24, dayStart: 0 });
    expect(lines(calendar)).toEqual([
      ['09-03', 500, 50, 450],
      ['10-03', 500, 90, 860],
      ['11-03', null, 120, 740],
    ]);
    expect(calendar.stretches.map(item => item.state)).toEqual(['partial', undefined, 'partial']);
  });

  it('ends at the hospital clock while the day is open and says the stretch is not over', () => {
    // 10:30 in Rapa Nui, UTC-5 in March.
    const open = closed({ period: 24, grouping: 6, now: new Date('2026-03-10T15:30:00Z') });
    expect(describeFluidStretch(open.stretches[0]!, 6)).toBe('09-03 06–12 h');
    expect(open.stretches[0]?.state).toBe('partial');
    expect(
      open.stretches.find(item => item.start === Date.parse('2026-03-10T06:00:00Z'))?.state
    ).not.toBe('partial');
  });

  it('keeps an entry typed slightly ahead of the clock', () => {
    const open = closed({
      period: 12,
      records: [record('2026-03-10T10:40', 70)],
      now: new Date('2026-03-10T15:30:00Z'),
    });
    expect(open.intake).toBe(70);
  });

  it('offers only the groupings that fit the period and falls back to the closest one', () => {
    expect(closed({ period: 12 }).groupings).toEqual([1, 6, 12]);
    expect(closed({ period: 168 }).groupings).toEqual([6, 12, 24]);
    expect(closed({ period: 168, grouping: 1 }).grouping).toBe(6);
    expect(closed({ period: 24, grouping: 24 }).grouping).toBe(12);
    expect(closed({ period: 24, grouping: 1 }).stretches).toHaveLength(24);
  });

  it('follows chosen dates with the day in use and never goes past the census', () => {
    const dates = { from: '2026-03-09', to: '2026-03-09' };
    expect(lines(closed({ period: 'dates', dates }))).toEqual([
      ['09-03 Día', 200, 50, 150],
      ['09-03 Noche', 300, 90, 360],
    ]);
    const calendar = closed({ period: 'dates', dates, grouping: 6 });
    expect([calendar.intake, calendar.output]).toEqual([540, 50]);
    expect(closed({ period: 'dates', dates: { from: '', to: '2030-01-01' } }).intake).toBe(1140);
  });

  it('shows the whole stay and admits when it was not read whole', () => {
    expect(closed({ period: 'all' })).toMatchObject({ intake: 1140, output: 260, cut: false });
    expect(closed({ period: 'all', admissionDate: '2026-01-02' }).cut).toBe(true);
    expect(closed({ period: 168 }).cut).toBe(false);
  });

  it('does not call one side alone a balance', () => {
    const windows = closed({ records: [record('2026-03-10T09:00', 500)] });
    expect([windows.intake, windows.output, windows.net]).toEqual([500, null, null]);
    expect(closed({ records: [] }).net).toBeNull();
  });

  it('asks for more days only when the period needs them', () => {
    const ask = { dates: NO_DATES, censusDate: '2026-03-10', admissionDate: '2026-02-20' };
    expect(resolveFluidLookback({ ...ask, period: 168 })).toBe(8);
    expect(resolveFluidLookback({ ...ask, period: 'all' })).toBe(19);
    expect(resolveFluidLookback({ ...ask, period: 'all', admissionDate: undefined })).toBe(31);
    expect(
      resolveFluidLookback({ ...ask, period: 'dates', dates: { from: '2025-01-01', to: '' } })
    ).toBe(31);
  });

  it('adds the volume of each kind and writes signed values', () => {
    expect(sumFluidsByName([...RECORDS, record('2026-03-10T10:00', 10, 'suero')], 'in')).toEqual([
      { name: 'Suero', ml: 2149 },
    ]);
    expect(sumFluidsByName(RECORDS, 'out').map(item => item.name)).toEqual(['Diuresis', 'Vómito']);
    expect([showSignedMl(1250), showSignedMl(-80.4), showSignedMl(0), showSignedMl(null)]).toEqual([
      '+1.250',
      '−80',
      '0',
      '—',
    ]);
  });
});
