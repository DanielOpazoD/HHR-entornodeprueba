// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FluidBalanceChart } from '@/features/census/components/vital-signs/FluidBalanceChart';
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
/** What Eloísa had until noon, for a patient of 80 kg: 0,5 ml/kg/h are 40 ml per hour. */
const show = (records: FluidBalanceRecord[]) => {
  const { stretches, grouping, content } = buildFluidWindows({
    records,
    windowStart: '2026-03-09',
    readUntil: Date.parse('2026-03-10T12:00:00Z'),
    period: 48,
    dates: { from: '', to: '' },
    censusDate: '2026-03-10',
    grouping: 12,
    dayHours: { day: 8, night: 20 },
    now: new Date('2026-04-01T12:00:00Z'),
  });
  const { container } = render(
    <FluidBalanceChart
      stretches={stretches}
      grouping={grouping}
      content={content}
      accumulated={false}
      reference={{ perHour: 40, name: '0,5 ml/kg/h' }}
      label="Diuresis"
      describe={stretch => stretch.name}
    />
  );
  return container.querySelectorAll('line[stroke-dasharray]').length;
};

describe('reference of the diuresis chart', () => {
  it('compares a stretch whose volume and hours are the same ones', () => {
    expect(show([urine('2026-03-10T09:00', 80)])).toBe(1);
    expect(screen.getByText('0,5 ml/kg/h')).toBeVisible();
  });

  it('is left out where a later entry of HHR is added to the hours read', () => {
    const later = urine('2026-03-10T16:00', 200, 'a');
    expect(show([urine('2026-03-10T09:00', 80), later])).toBe(0);
    expect(screen.queryByText('0,5 ml/kg/h')).toBeNull();
    // The night before was read whole and keeps its own.
    expect(show([urine('2026-03-09T22:00', 400), urine('2026-03-10T09:00', 80), later])).toBe(1);
  });
});
