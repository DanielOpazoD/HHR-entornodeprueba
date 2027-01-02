import { describe, expect, it } from 'vitest';
import {
  buildFluidWindows,
  describeUrineRate,
  foldEmptyStretches,
  parseWeightKg,
  resolveFluidLookback,
  showSignedMl,
  sumFluidsByName,
  urineReferenceFor,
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
    dayHours: { day: 8, night: 20 },
    now: new Date('2026-04-01T12:00:00Z'),
    ...over,
  });
const lines = (windows: ReturnType<typeof closed>) =>
  windows.stretches.map(item => [item.name, item.intake, item.output, item.accumulated]);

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

  it('opens day, night and the 24 hours at the hours the hospital chose', () => {
    expect(lines(closed({ grouping: 24 }))).toEqual([
      ['09-03', 500, 140, 360],
      ['10-03', 500, 120, 740],
    ]);
    // Day from 07:00 to 20:59, night from 21:00 to 06:59: each one with its own length.
    const moved = closed({ dayHours: { day: 7, night: 21 } });
    expect(lines(moved).slice(0, 4)).toEqual([
      ['09-03 Día', 540, 50, 490],
      ['09-03 Noche', null, 90, 400],
      ['10-03 Día', 500, null, 900],
      ['10-03 Noche', null, null, 900],
    ]);
    const calendar = closed({ grouping: 24, dayHours: { day: 0, night: 20 } });
    // With the day opening at midnight the census closes at midnight too.
    expect(lines(calendar)).toEqual([
      ['09-03', 540, 50, 490],
      ['10-03', 500, 90, 900],
    ]);
  });

  it('ends at the hospital clock while the day is open and says the stretch is not over', () => {
    // 10:30 in Rapa Nui, UTC-5 in March.
    const open = closed({
      period: 24,
      grouping: 6,
      records: [record('2026-03-09T11:00', 30), ...RECORDS.slice(3)],
      now: new Date('2026-03-10T15:30:00Z'),
    });
    expect(open.stretches[0]?.name).toBe('09-03 06–12 h');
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
    expect(closed({ period: 24, grouping: 1 }).stretches).toHaveLength(23);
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

  it('leaves out the stretches before the first record and folds the empty ones in between', () => {
    const windows = closed({
      period: 168,
      records: [record('2026-03-07T09:00', 100), record('2026-03-10T09:00', 500)],
    });
    expect(windows.stretches[0]?.name).toBe('07-03 Día');
    expect(
      foldEmptyStretches(windows.stretches).map(line => [line[0]!.name, line.at(-1)!.name])
    ).toEqual([
      ['07-03 Día', '07-03 Día'],
      ['07-03 Noche', '09-03 Noche'],
      ['10-03 Día', '10-03 Día'],
      ['10-03 Noche', '10-03 Noche'],
    ]);
  });

  it('counts back from the moment the saved records were known, not from now', () => {
    const saved = closed({
      period: 24,
      records: RECORDS.slice(0, 7),
      readUntil: Date.parse('2026-03-10T10:00:00Z'),
    });
    expect(saved.stretches.at(-1)).toMatchObject({ name: '10-03 Día', state: 'partial' });
    expect(saved.intake).toBe(800);
  });

  describe('diuresis', () => {
    const urine = (when: string, ml: number) => record(when, ml, 'Diuresis', 'out');

    it('tells what was recorded, so nobody is shown a balance of one side', () => {
      expect(closed().content).toBe('balance');
      expect(closed({ records: [urine('2026-03-10T09:00', 300)] }).content).toBe('urine');
      expect(closed({ records: [record('2026-03-10T09:00', 90, 'Vómito', 'out')] }).content).toBe(
        'output'
      );
      expect(closed({ records: [record('2026-03-10T09:00', 500)] }).content).toBe('intake');
      expect(closed({ records: [] }).content).toBe('empty');
    });

    it('divides by the hours since the day or night its record began, not by the whole period', () => {
      const windows = closed({
        period: 168,
        grouping: 24,
        records: [urine('2026-03-09T22:00', 600), urine('2026-03-10T10:00', 2400)],
      });
      // Night of the 9th (12 h) and the whole day of the 10th (24 h).
      expect(windows.urineHours).toBe(36);
      expect(
        windows.stretches.filter(item => item.urine).map(item => [item.urine, item.urineHours])
      ).toEqual([
        [600, 12],
        [2400, 24],
      ]);
      expect(describeUrineRate(windows.stretches.at(-1)!, 80)).toEqual({
        perHour: '100',
        perKg: '1,3',
      });
    });

    it('leaves out the days without any record and gives the same total however it is grouped', () => {
      const records = [urine('2026-03-07T09:00', 1200), urine('2026-03-10T09:00', 1200)];
      const totals = ([6, 12, 24] as const).map(
        grouping => closed({ period: 168, grouping, records }).urineHours
      );
      expect(totals).toEqual([48, 48, 48]);
    });

    it('counts the elapsed hours of an open stretch and gives no rate in its first hour', () => {
      // 12:00 in Rapa Nui, UTC-5 in March.
      const at = (now: string, grouping: 12 | 24 = 12) =>
        closed({
          now: new Date(now),
          grouping,
          records: [urine('2026-03-09T09:00', 900), urine('2026-03-10T08:10', 200)],
        }).stretches.at(-1)!;
      expect(at('2026-03-10T17:00:00Z').urineHours).toBe(4);
      expect(describeUrineRate(at('2026-03-10T17:00:00Z'), null)).toEqual({
        perHour: '50',
        perKg: '—',
      });
      expect(describeUrineRate(at('2026-03-10T13:30:00Z'), 70).perHour).toBe('—');
    });

    describe('with entries added in HHR', () => {
      const added = (when: string, ml: number): FluidBalanceRecord => ({
        ...record(when, ml, 'Diuresis', 'out'),
        manualId: when,
      });
      const row = (item: ReturnType<typeof closed>['stretches'][number]) => [
        item.name,
        item.urine,
        describeUrineRate(item, null).perHour,
        item.state,
      ];

      it('keeps the rate of what was read when a later one is added', () => {
        const read = record('2026-03-10T09:00', 480, 'Diuresis', 'out');
        const until = { period: 24 as const, readUntil: Date.parse('2026-03-10T12:00:00Z') };
        expect(closed({ ...until, records: [read] }).stretches.map(row)).toEqual([
          ['10-03 Día', 480, '120', 'partial'],
        ]);
        const windows = closed({ ...until, records: [read, added('2026-03-11T02:00', 300)] });
        expect(windows.stretches.map(row)).toEqual([
          ['10-03 Día', 480, '120', 'partial'],
          ['10-03 Noche', 300, '—', 'unread'],
        ]);
        expect(windows).toMatchObject({ urine: 780, ratedUrine: 480, urineHours: 4 });
      });

      it('shows those before the days read, and tells unread stretches from empty ones', () => {
        const windows = closed({
          period: 'all',
          admissionDate: '2026-02-20',
          windowStart: '2026-03-08',
          records: [
            added('2026-03-05T10:00', 200),
            record('2026-03-09T09:00', 600, 'Diuresis', 'out'),
          ],
        });
        expect(windows).toMatchObject({ urine: 800, cut: true });
        expect(
          foldEmptyStretches(windows.stretches).map(line => [line.length, ...row(line[0]!)])
        ).toEqual([
          [1, '05-03 Día', 200, '—', 'unread'],
          [4, '05-03 Noche', null, '—', 'unread'],
          [3, '07-03 Noche', null, '—', 'partial'],
          [1, '09-03 Día', 600, '50', undefined],
          [3, '09-03 Noche', null, '—', undefined],
        ]);
        expect(
          closed({ period: 24, windowStart: '2026-03-08', records: windows.records })
        ).toMatchObject({ content: 'empty' });
      });

      it('gives volumes and no rate when nothing was read', () => {
        const windows = closed({
          period: 'all',
          windowStart: null,
          records: [added('2026-03-09T10:00', 200), added('2026-03-10T10:00', 300)],
        });
        expect(windows).toMatchObject({ content: 'urine', urine: 500, urineHours: null });
        expect(windows.stretches.every(item => item.state === 'unread')).toBe(true);
      });
    });

    it('names the last one and whether the day is still open', () => {
      const records = [urine('2026-03-09T09:00', 400), record('2026-03-10T09:00', 500)];
      const at = Date.parse('2026-03-09T09:00:00Z');
      expect(closed({ period: 12, records })).toMatchObject({ lastUrineAt: at, isOpen: false });
      const now = new Date('2026-03-10T17:00:00Z');
      expect(closed({ records, now }).isOpen).toBe(true);
      expect(closed({ records, now, readUntil: at }).isOpen).toBe(false);
    });

    it('takes one ml/kg/h in the first year, half afterwards and none without an age', () => {
      expect(
        (['newborn', 'infant', 'child_1_4', 'adult', 'unknown'] as const).map(urineReferenceFor)
      ).toEqual([1, 1, 0.5, 0.5, null]);
    });

    it('reads a typed weight with comma or point and refuses an impossible one', () => {
      expect(['72', '3,45', ' 80.5 '].map(parseWeightKg)).toEqual([72, 3.45, 80.5]);
      expect(['', '0', '-70', '720', '7 0', 'kg'].map(parseWeightKg)).toEqual(Array(6).fill(null));
    });
  });
});
