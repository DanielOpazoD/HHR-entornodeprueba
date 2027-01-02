import { describe, expect, it } from 'vitest';
import { fluidSummaryText } from '@/features/census/controllers/fluidBalanceSummary';
import { buildFluidWindows } from '@/features/census/controllers/fluidBalanceWindows';
import type { FluidBalanceRecord } from '@/types/domain/patient';

const urine = (when: string, ml: number, manualId?: string): FluidBalanceRecord => ({
  key: when,
  at: Date.parse(`${when}:00Z`),
  kind: 'out',
  name: 'Diuresis',
  isUrine: true,
  ml,
  manualId,
});
const copy = (
  records: FluidBalanceRecord[],
  { windowStart = '2026-03-09' as string | null, readUntil = undefined as number | undefined } = {}
) =>
  fluidSummaryText(
    buildFluidWindows({
      records,
      windowStart,
      readUntil,
      period: 48,
      dates: { from: '', to: '' },
      censusDate: '2026-03-10',
      admissionDate: '2026-03-01',
      grouping: 12,
      dayHours: { day: 8, night: 20 },
      now: new Date('2026-04-01T12:00:00Z'),
    }),
    { periodName: 'Últimas 48 horas', weightKg: 80, windowStart, readUntil }
  );

describe('copied summary of the balance', () => {
  it('gives the totals of its period', () => {
    expect(copy([urine('2026-03-10T09:00', 960)])).toBe(
      'Diuresis, Últimas 48 horas: Diuresis 960 ml, Por hora 40 ml/h (en 24 h con registro), Por peso 0,5 ml/kg/h.'
    );
    expect(copy([])).toBe('Balance hídrico, Últimas 48 horas: sin registros.');
  });

  it('says what it does not cover and what was added in HHR', () => {
    const until = Date.parse('2026-03-10T12:00:00Z');
    const text = copy([urine('2026-03-10T09:00', 480), urine('2026-03-10T16:00', 200, 'a')], {
      windowStart: '2026-03-10',
      readUntil: until,
    });
    expect(text).toContain('Diuresis 680 ml, Por hora 120 ml/h (en 4 h con registro)');
    expect(text).toContain(
      ' · incluye 200 ml agregados en HHR · Eloísa leída desde el 10-03 · Eloísa leída hasta el 10-03 12:00.'
    );
    expect(copy([urine('2026-03-10T16:00', 200, 'a')], { windowStart: null })).toMatch(
      /incluye 200 ml agregados en HHR · sin lectura de Eloísa\.$/
    );
  });
});
