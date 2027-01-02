import { describe, expect, it } from 'vitest';
import {
  joinManualDiuresis,
  newDiuresisDraft,
  readDiuresisDraft,
} from '@/features/census/controllers/manualDiuresis';
import type { FluidBalanceRecord } from '@/types/domain/patient';

const dayHours = { day: 8, night: 20 };
const at = (when: string) => Date.parse(`${when}:00Z`);
const urine = (when: string, ml: number): FluidBalanceRecord => ({
  key: when,
  at: at(when),
  kind: 'out',
  name: 'Diuresis',
  isUrine: true,
  ml,
});
// 15:00 of the 10th in Rapa Nui, UTC-5 in March.
const now = new Date('2026-03-10T20:00:00Z');

describe('diuresis typed by hand', () => {
  it('starts now in the open census and only with the day in a past one', () => {
    expect(newDiuresisDraft('2026-03-10', dayHours, now)).toEqual({
      day: '2026-03-10',
      time: '15:00',
      volume: '',
    });
    // Before 08:00 the census of the day before is still open.
    const dawn = new Date('2026-03-11T08:00:00Z');
    expect(newDiuresisDraft('2026-03-10', dayHours, dawn)).toMatchObject({
      day: '2026-03-11',
      time: '03:00',
    });
    expect(newDiuresisDraft('2026-03-08', dayHours, now)).toEqual({
      day: '2026-03-08',
      time: '',
      volume: '',
    });
  });

  it('accepts only an hour of the stay that already passed and a whole volume', () => {
    const read = (day: string, time: string, volume: string, censusDate = '2026-03-10') =>
      readDiuresisDraft(
        { day, time, volume },
        {
          censusDate,
          admissionDate: '2026-03-05',
          dayHours,
          records: [urine('2026-03-10T09:00', 200)],
          now,
        }
      );
    expect(read('2026-03-10', '14:00', ' 300 ')).toEqual({ at: at('2026-03-10T14:00'), ml: 300 });
    expect(read('2026-03-10', '14:00', '1.500')).toMatchObject({ ml: 1500 });
    expect(read('2026-03-10', '14:00', '0')).toMatchObject({ ml: 0 });
    for (const volume of ['', '-3', '30,5', '1.5', '5001', 'x']) {
      expect(read('2026-03-10', '14:00', volume)).toEqual({
        error: 'Indica un volumen entre 0 y 5.000 ml.',
      });
    }
    expect(read('2026-03-10', '', '300')).toEqual({ error: 'Indica la fecha y la hora.' });
    expect(read('2026-03-10', '15:01', '300')).toEqual({ error: 'Esa hora aún no llega.' });
    expect(read('2026-03-04', '14:00', '300')).toEqual({ error: 'Es anterior al ingreso.' });
    expect(read('2026-03-10', '09:00', '200')).toEqual({
      error: 'Esa diuresis ya está registrada.',
    });
    expect(read('2026-03-09', '08:00', '300', '2026-03-08')).toEqual({
      error: 'Este censo llega hasta el 09-03 a las 08:00.',
    });
  });

  it('counts once what Eloísa also has and sets apart what only looks the same', () => {
    const records = [urine('2026-03-10T09:00', 200), urine('2026-03-10T12:00', 300)];
    const entry = (id: string, when: string, ml: number, isVoided = false) => ({
      id,
      at: at(when),
      ml,
      isVoided,
    });
    const joined = joinManualDiuresis(records, [
      entry('same', '2026-03-10T09:00', 200),
      entry('alike', '2026-03-10T11:30', 300),
      entry('other', '2026-03-10T10:00', 250),
      entry('void', '2026-03-10T10:30', 900, true),
    ]);
    expect(joined.records.map(record => [record.manualId, record.ml])).toEqual([
      [undefined, 200],
      ['other', 250],
      ['alike', 300],
      [undefined, 300],
    ]);
    expect(joined.alike).toMatchObject([{ manual: { manualId: 'alike' }, eloisa: records[1] }]);
  });
});
