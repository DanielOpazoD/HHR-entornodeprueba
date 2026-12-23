// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { REGULAR_BEDS } from '@/constants/beds';
import { EMPTY_PATIENT } from '@/constants/patient';
import { calculateStats } from '@/services/calculations/statsCalculator';
import { DataFactory } from '@/tests/factories/DataFactory';
import { CensusSummarySwitcher } from '@/features/census/components/CensusSummarySwitcher';

const reads = vi.hoisted(() => vi.fn());
vi.mock('@/features/cudyr/public', () => ({
  CudyrMonthlyIndicator: ({ date }: { date: string }) => {
    reads(date);
    return <section aria-label="Cumplimiento CUDYR mensual">83% · {date}</section>;
  },
}));

describe('Census summary toggle', () => {
  it('shows 17 occupied and one free with a UEA patient and three separate cribs', () => {
    const patient = (bedId: string) => ({ ...EMPTY_PATIENT, bedId, patientName: 'Ejemplo' });
    const stats = calculateStats({
      ...Object.fromEntries(REGULAR_BEDS.map(({ id }) => [id, patient(id)])),
      BOX1: patient('BOX1'),
      NEO1: { ...patient('NEO1'), bedMode: 'Cuna' },
      H5C1: { ...patient('H5C1'), clinicalCrib: patient('H5C1-crib') },
      H5C2: { ...patient('H5C2'), clinicalCrib: patient('H5C2-crib') },
    });
    render(<CensusSummarySwitcher date="2026-08-31" stats={stats} />);
    expect(stats.totalHospitalized).toBe(21);
    for (const [label, value] of Object.entries({
      'Ocu.': 17,
      'Cap.': 18,
      'Lib.': 1,
      'Bloq.': 0,
      Cunas: 3,
    })) {
      expect(screen.getByText(label).nextElementSibling?.textContent).toBe(String(value));
    }
  });

  it('hides Cunas when zero while keeping Bloq. visible at zero', () => {
    const stats = {
      ...DataFactory.createMockStatistics(),
      occupiedBeds: 12,
      blockedBeds: 0,
      serviceCapacity: 18,
      availableCapacity: 6,
      totalCribsUsed: 0,
    };
    render(<CensusSummarySwitcher date="2026-08-31" stats={stats} />);
    expect(screen.queryByText('Cunas')).not.toBeInTheDocument();
    expect(screen.getByText('Bloq.').nextElementSibling).toHaveTextContent('0');
    expect(screen.getByText('Ocu.').nextElementSibling).toHaveTextContent('12');
    expect(screen.getByText('Lib.').nextElementSibling).toHaveTextContent('6');
  });

  it.each([
    [-1, 'Exceso', 1],
    [0, 'Lib.', 0],
    [3, 'Lib.', 3],
  ] as const)(
    'distinguishes available beds from excess occupancy at %s',
    (availableCapacity, label, expected) => {
      const stats = { ...DataFactory.createMockStatistics(), availableCapacity };
      render(<CensusSummarySwitcher date="2026-08-31" stats={stats} />);
      expect(screen.getByText(label).nextElementSibling).toHaveTextContent(String(expected));
    }
  );

  it('opens monthly CUDYR on demand, returns to beds, and follows the selected month', async () => {
    const view = render(
      <CensusSummarySwitcher date="2026-08-31" stats={DataFactory.createMockStatistics()} />
    );
    expect(reads).not.toHaveBeenCalled();
    expect(screen.getByText('Censo Camas')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar cumplimiento CUDYR mensual' }));
    expect(await screen.findByRole('region', { name: 'Cumplimiento CUDYR mensual' })).toBeVisible();
    expect(screen.getByText('Censo Camas')).not.toBeVisible();
    view.rerender(
      <CensusSummarySwitcher date="2026-09-30" stats={DataFactory.createMockStatistics()} />
    );
    expect(screen.getByText('83% · 2026-09-30')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar camas y movimientos' }));
    expect(screen.getByText('Censo Camas')).toBeVisible();
    expect(
      screen.getByRole('region', { name: 'Cumplimiento CUDYR mensual', hidden: true })
    ).not.toBeVisible();
  });
});
