// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { CudyrMonthlyIndicator } from '@/features/cudyr/components/CudyrMonthlyIndicator';
import { buildCudyrReport } from '@/services/cudyr/cudyrReportModel';
import { confirmedReportInput } from '../../services/cudyr/reportFixtures';
import type { RayenSyncMeta } from '@/types/domain/rayenSync';
import { loadCudyrReport } from '@/services/cudyr/cudyrReportLoader';
import { admitSyntheticSession, clearSyntheticSession } from '@/tests/utils/syntheticSession';
const context = vi.hoisted(() => ({
  record: null as { date: string; lastUpdated?: string; rayenSync?: RayenSyncMeta } | null,
}));
let generation = 'a';
vi.mock('@/context/DailyRecordContext', () => ({
  useDailyRecordData: () => ({ record: context.record, bootstrapPhase: 'confirmed_empty' }),
  useDailyRecordMeta: () => ({
    date: context.record?.date,
    rayenCoverageCompletedAt: context.record?.rayenSync?.coverage?.completedAt || '',
    activeExtraBeds: [],
  }),
}));
vi.mock('@/services/cudyr/cudyrReportLoader', () => ({ loadCudyrReport: vi.fn() }));
const dataset = (from: string, to: string, count: number, categorized: number) => {
  const data = buildCudyrReport(confirmedReportInput());
  const date = from.startsWith('2026-10') ? '2026-10-08' : from.slice(0, 7) + '-28';
  const row = { ...data.rows[0], date, applicationPending: false };
  return {
    ...data,
    from,
    to,
    generatedAt: '2026-10-10T20:00:00Z',
    rows: Array.from({ length: count }, (_, index) => ({
      ...row,
      key: `synthetic-${index}`,
      ...(index >= categorized
        ? { cudyrStatus: 'sin_registro_observado' as const, evaluation: null }
        : {}),
    })),
    coverage: [{ date, state: 'disponible' as const, lastSyncedAt: '', runId: '' }],
  };
};
const synced = (completedAt: string) => ({
  date: '2026-10-10',
  rayenSync: {
    at: completedAt,
    by: 'Operador sintético',
    status: 'complete' as const,
    coverage: { total: 1, completed: 1, errors: 0, sourceErrors: 0, completedAt },
  },
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-10T20:00:00Z'));
  generation += 'a';
  admitSyntheticSession('owner-a', generation);
  context.record = null;
  sessionStorage.clear();
  vi.mocked(loadCudyrReport)
    .mockReset()
    .mockImplementation(async (from, to) =>
      from.startsWith('2026-08')
        ? dataset(from, to, 10, 8)
        : from.startsWith('2026-09')
          ? dataset(from, to, 10, 9)
          : dataset(from, to, 100, 50)
    );
});
afterEach(() => {
  vi.useRealTimers();
  clearSyntheticSession();
});
describe('Interactive census CUDYR card', () => {
  it('navigates cleaned months without repeating loaded reads and shows a weighted annual rate', async () => {
    render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await waitFor(() => expect(screen.getByText(/Acum\. 2026/)).toHaveTextContent('56%'));
    expect(screen.getByText('50/100 elegibles')).toBeVisible();
    expect(screen.queryByText(/Provisional|desde ago\./i)).not.toBeInTheDocument();
    expect(screen.getAllByRole('option').map(option => option.getAttribute('value'))).toEqual([
      '2026-08',
      '2026-09',
      '2026-10',
    ]);
    expect(screen.getByRole('button', { name: 'Mes siguiente' })).toBeDisabled();
    expect(loadCudyrReport).toHaveBeenCalledTimes(3);
    expect(vi.mocked(loadCudyrReport).mock.calls.map(call => call[1])).toEqual(
      expect.arrayContaining(['2026-08-31', '2026-09-30', '2026-10-09'])
    );
    fireEvent.click(screen.getByRole('button', { name: 'Mes anterior' }));
    expect(screen.getByText('9/10 elegibles')).toBeVisible();
    expect(screen.getByText(/Acum\. 2026/)).toHaveTextContent('85%');
    fireEvent.click(screen.getByRole('button', { name: 'Mes anterior' }));
    expect(screen.getByText('8/10 elegibles')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Mes anterior' })).toBeDisabled();
    fireEvent.change(screen.getByRole('combobox', { name: 'Mes de CUDYR' }), {
      target: { value: '2026-10' },
    });
    expect(screen.getByText('50/100 elegibles')).toBeVisible();
    expect(loadCudyrReport).toHaveBeenCalledTimes(3);
  });
  it('keeps the last good snapshot visibly local if the first completed sync refresh fails', async () => {
    const view = render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await screen.findByText('50/100 elegibles');
    view.unmount();
    vi.setSystemTime(new Date('2026-10-10T21:01:00Z'));
    context.record = synced('2026-10-10T21:00:00Z');
    vi.mocked(loadCudyrReport).mockRejectedValue(new Error('Lectura fallida'));
    render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await waitFor(() =>
      expect(screen.getByTestId('cudyr-indicator-footer')).toHaveTextContent('Local')
    );
    expect(screen.getByText('50/100 elegibles')).toBeVisible();
    expect(screen.getByTestId('cudyr-indicator-footer')).not.toHaveTextContent('Copia local');
    expect(screen.queryByText(/Provisional|desde ago\./i)).not.toBeInTheDocument();
  });

  it('reuses the daily snapshot across census edits, focus changes and remounts', async () => {
    context.record = { date: '2026-10-10', lastUpdated: 'before' };
    const view = render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await waitFor(() => expect(screen.getByText(/Acum\. 2026/)).toHaveTextContent('56%'));
    expect(loadCudyrReport).toHaveBeenCalledTimes(3);
    context.record = { ...context.record, lastUpdated: 'after-edit' };
    vi.setSystemTime(new Date('2026-10-11T04:30:00Z')); // Still October 10 in Rapa Nui.
    view.rerender(<CudyrMonthlyIndicator date="2026-10-09" />);
    fireEvent.focus(window);
    expect(screen.getByText('50/100 elegibles')).toBeVisible();
    view.unmount();
    render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await screen.findByText('50/100 elegibles');
    expect(loadCudyrReport).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId('cudyr-indicator-footer')).not.toHaveTextContent('Leyendo');
  });

  it('updates on the first finished sync, ignores later ones and starts a new Rapa Nui day', async () => {
    context.record = { date: '2026-10-10', lastUpdated: 'before' };
    const view = render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await waitFor(() => expect(screen.getByText(/Acum\. 2026/)).toHaveTextContent('56%'));
    vi.mocked(loadCudyrReport).mockImplementation(async (from, to) => dataset(from, to, 100, 60));
    vi.setSystemTime(new Date('2026-10-10T20:06:00Z'));
    context.record = {
      date: '2026-10-10',
      rayenSync: { at: '2026-10-10T20:05:00Z', by: 'Sintético', status: 'applied' },
    };
    view.rerender(<CudyrMonthlyIndicator date="2026-10-10" />);
    expect(loadCudyrReport).toHaveBeenCalledTimes(3); // Clinical save not finished yet.
    context.record = synced('2026-10-10T20:05:00Z');
    view.rerender(<CudyrMonthlyIndicator date="2026-10-10" />);
    await screen.findByText('60/100 elegibles');
    expect(loadCudyrReport).toHaveBeenCalledTimes(4);
    vi.setSystemTime(new Date('2026-10-10T22:01:00Z'));
    context.record = synced('2026-10-10T22:00:00Z');
    view.rerender(<CudyrMonthlyIndicator date="2026-10-10" />);
    view.unmount();
    const reopened = render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await screen.findByText('60/100 elegibles');
    expect(loadCudyrReport).toHaveBeenCalledTimes(4);
    vi.setSystemTime(new Date('2026-10-11T05:01:00Z')); // Next clinical day.
    fireEvent.focus(window);
    await waitFor(() => expect(loadCudyrReport).toHaveBeenCalledTimes(7));
    reopened.unmount();
  });

  it('updates the previous month when the first-day sync archives its final night', async () => {
    vi.setSystemTime(new Date('2026-10-01T20:00:00Z'));
    context.record = { date: '2026-10-01' };
    const view = render(<CudyrMonthlyIndicator date="2026-10-01" />);
    await waitFor(() => expect(screen.getByText(/Acum\. 2026/)).toHaveTextContent('85%'));
    expect(loadCudyrReport).toHaveBeenCalledTimes(2);
    vi.mocked(loadCudyrReport).mockImplementation(async (from, to) =>
      dataset(from, to, 10, from.startsWith('2026-09') ? 10 : 8)
    );
    vi.setSystemTime(new Date('2026-10-01T20:06:00Z'));
    context.record = { ...synced('2026-10-01T20:05:00Z'), date: '2026-10-01' };
    view.rerender(<CudyrMonthlyIndicator date="2026-10-01" />);
    await waitFor(() => expect(screen.getByText(/Acum\. 2026/)).toHaveTextContent('90%'));
    expect(loadCudyrReport).toHaveBeenCalledTimes(3);
  });

  it('does not publish an annual percentage when a monthly read fails', async () => {
    vi.mocked(loadCudyrReport).mockImplementation(async (from, to) => {
      if (from.startsWith('2026-09')) throw new Error('No se pudo leer');
      return dataset(from, to, 100, 50);
    });
    render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await waitFor(() => expect(screen.getByText(/Acum\. 2026/)).toHaveTextContent('No disponible'));
    expect(screen.getByText('50/100 elegibles')).toBeVisible();
    expect(screen.getByText(/Acum\. 2026/)).not.toHaveTextContent('50%');
  });
  it('clears displayed summaries on session change and follows the census month', async () => {
    const view = render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await screen.findByText('50/100 elegibles');
    generation += 'new';
    act(() => admitSyntheticSession('owner-a', generation));
    vi.mocked(loadCudyrReport).mockImplementation(async (from, to) => dataset(from, to, 2, 1));
    view.rerender(<CudyrMonthlyIndicator date="2026-09-30" />);
    expect(screen.queryByText('50/100 elegibles')).not.toBeInTheDocument();
    await screen.findByText('1/2 elegibles');
    expect(screen.getByRole('combobox')).toHaveValue('2026-09');
  });
  it('hides the previous person’s summaries as soon as the session changes, without another render', async () => {
    render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await screen.findByText('50/100 elegibles');
    vi.mocked(loadCudyrReport).mockImplementation(() => new Promise(() => {}));
    act(() => admitSyntheticSession('owner-b', 'b'));
    expect(screen.queryByText('50/100 elegibles')).not.toBeInTheDocument();
  });
  it('aborts obsolete in-flight readers when navigating quickly across a longer history', async () => {
    vi.setSystemTime(new Date('2027-04-10T20:00:00Z'));
    vi.mocked(loadCudyrReport).mockImplementation(() => new Promise(() => {}));
    const view = render(<CudyrMonthlyIndicator date="2027-04-10" />);
    await waitFor(() => expect(loadCudyrReport).toHaveBeenCalledTimes(2));
    const selector = screen.getByRole('combobox');
    for (const month of ['2027-03', '2027-02', '2027-01', '2027-04']) {
      fireEvent.change(selector, { target: { value: month } });
      await waitFor(() =>
        expect(
          vi.mocked(loadCudyrReport).mock.calls.filter(call => !call[2]?.aborted).length
        ).toBeLessThanOrEqual(2)
      );
    }
    expect(vi.mocked(loadCudyrReport).mock.calls.some(call => call[2]?.aborted)).toBe(true);
    view.unmount();
    expect(vi.mocked(loadCudyrReport).mock.calls.every(call => call[2]?.aborted)).toBe(true);
  });
  it('handles an open first day without reading or including it in the annual denominator', async () => {
    vi.setSystemTime(new Date('2026-08-01T20:00:00Z'));
    render(<CudyrMonthlyIndicator date="2026-08-01" />);
    expect(screen.getByText('Sin días cerrados')).toBeVisible();
    expect(screen.getByText(/Acum\. 2026/)).not.toHaveTextContent('Leyendo');
    expect(loadCudyrReport).not.toHaveBeenCalled();
  });
});
