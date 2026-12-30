// @vitest-environment jsdom
import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useDailyRecordMeta, useDailyRecordMovements } from '@/context/DailyRecordContext';
import { CensusRegisterSections } from '@/features/census/components/CensusRegisterSections';
import { DataFactory } from '@/tests/factories/DataFactory';
import {
  CensusTestHarness,
  createCensusTestDailyRecordValue,
} from '@/tests/support/censusTestHarness';
import type { DailyRecord } from '@/types/domain/dailyRecord';

const renders = vi.hoisted(() => ({ discharges: vi.fn(), transfers: vi.fn(), cma: vi.fn() }));
const MovementProbe = ({ bucket }: { bucket: keyof typeof renders }) => {
  const recordDate = useDailyRecordMeta()?.date || '';
  const movements = useDailyRecordMovements();
  renders[bucket]();
  return (
    <output data-testid={bucket}>
      {recordDate}:{movements?.[bucket]?.length ?? 0}
    </output>
  );
};
vi.mock('@/features/census/components/DischargesSection', () => ({
  DischargesSection: () => <MovementProbe bucket="discharges" />,
}));
vi.mock('@/features/census/components/TransfersSection', () => ({
  TransfersSection: () => <MovementProbe bucket="transfers" />,
}));
vi.mock('@/features/census/components/CMASection', () => ({
  CMASection: () => <MovementProbe bucket="cma" />,
}));
vi.mock('@/features/census/components/CensusModals', () => ({
  CensusModals: () => <div data-testid="synthetic-census-modals" />,
}));

describe('census register rendering through the real provider', () => {
  it('skips twenty unrelated parent/bed updates but still publishes movements, date and access changes', () => {
    vi.clearAllMocks();
    const base = DataFactory.createMockDailyRecord('2026-10-01');
    const props = {
      readOnly: true,
      accessProfile: 'default' as const,
    };
    const viewOf = (
      record: DailyRecord,
      nextProps: React.ComponentProps<typeof CensusRegisterSections> = props
    ) => (
      <CensusTestHarness
        dailyRecord={createCensusTestDailyRecordValue({
          record,
          overrides: { syncStatus: 'saved' },
        })}
      >
        <CensusRegisterSections {...nextProps} />
      </CensusTestHarness>
    );
    const view = render(viewOf(base));
    for (let i = 1; i <= 20; i++)
      view.rerender(viewOf({ ...base, beds: { ...base.beds }, lastUpdated: `revision-${i}` }));
    for (const spy of Object.values(renders)) expect(spy).toHaveBeenCalledTimes(1);
    const moved = { ...base, discharges: [DataFactory.createMockDischarge()] };
    view.rerender(viewOf(moved));
    expect(screen.getByTestId('discharges')).toHaveTextContent('2026-10-01:1');
    view.rerender(viewOf({ ...moved, date: '2026-10-02' }));
    expect(screen.getByTestId('discharges')).toHaveTextContent('2026-10-02:1');
    view.rerender(viewOf(moved, { ...props, accessProfile: 'specialist' }));
    expect(screen.queryByTestId('discharges')).not.toBeInTheDocument();
  });
});
