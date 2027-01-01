// @vitest-environment jsdom
import { act, fireEvent, render as renderBare, screen, waitFor } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CudyrMonthlyIndicator } from '@/features/cudyr/public';
import { clinicalIndicatorSlot } from '@/features/cudyr/hooks/useCudyrIndicatorRead';
import { cudyrReportCache } from '@/features/cudyr/services/cudyrReportCache';
import { loadCudyrReport } from '@/features/cudyr/services/cudyrReportLoader';
import type { RayenSyncMeta } from '@/types/domain/rayenSync';
import {
  readCudyrIndicatorSummary,
  readCudyrMonthProjection,
  type CudyrIndicatorSummaryReply,
} from '@/services/cudyr/cudyrMonthProjectionService';
import { DataFactory } from '@/tests/factories/DataFactory';
import {
  CensusTestHarness,
  createCensusTestDailyRecordValue,
  createCensusTestUIValue,
} from '@/tests/support/censusTestHarness';
import { admitSyntheticSession, clearSyntheticSession } from '@/tests/utils/syntheticSession';

const context = vi.hoisted(() => ({
  record: null as { date: string; lastUpdated?: string; rayenSync?: RayenSyncMeta } | null,
}));
let generation = 'a';

const ui = createCensusTestUIValue();
// Read on every render, so a test that replaces `context.record` and rerenders sees the new day.
const wrapper = ({ children }: { children: ReactNode }) => (
  <CensusTestHarness
    ui={ui}
    dailyRecord={createCensusTestDailyRecordValue({
      record: context.record
        ? DataFactory.createMockDailyRecord(context.record.date, context.record)
        : null,
    })}
  >
    {children}
  </CensusTestHarness>
);
const render = (node: ReactElement) => renderBare(node, { wrapper });

vi.mock('@/services/cudyr/cudyrMonthProjectionService', () => ({
  readCudyrIndicatorSummary: vi.fn(),
  readCudyrMonthProjection: vi.fn(),
}));

const monthEntry = (
  eligible: number,
  categorized: number,
  through: string,
  state: 'ready' | 'missing' | 'partial' = 'ready'
) => ({
  state,
  revision: 1,
  eligible,
  categorized,
  through,
  quality: 'Provisional' as const,
  pendingDays: 0,
  reviewDays: 0,
});

const defaultSummary = (throughMonth: string): CudyrIndicatorSummaryReply => ({
  generatedAt: '2026-10-10T20:00:00Z',
  months: {
    '2026-08': monthEntry(10, 8, '2026-08-31'),
    ...(throughMonth >= '2026-09' ? { '2026-09': monthEntry(10, 9, '2026-09-30') } : {}),
    ...(throughMonth >= '2026-10' ? { '2026-10': monthEntry(100, 50, '2026-10-08') } : {}),
  },
});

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
  vi.mocked(readCudyrIndicatorSummary)
    .mockReset()
    .mockImplementation(async throughMonth => defaultSummary(throughMonth));
  vi.mocked(readCudyrMonthProjection).mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  clearSyntheticSession();
});

describe('Interactive census CUDYR card (1-call aggregate indicator)', () => {
  it('loads all months of the year in ONE aggregate call and navigates without extra network requests', async () => {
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
    expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(1);
    expect(readCudyrIndicatorSummary).toHaveBeenCalledWith(
      '2026-10',
      expect.objectContaining({ check: expect.any(Function) }),
      expect.objectContaining({ onResponse: expect.any(Function) })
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
    expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(1);
  });

  it('keeps the last good snapshot visibly local if the first completed sync refresh fails', async () => {
    const view = render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await screen.findByText('50/100 elegibles');
    view.unmount();
    vi.setSystemTime(new Date('2026-10-10T21:01:00Z'));
    context.record = synced('2026-10-10T21:00:00Z');
    vi.mocked(readCudyrIndicatorSummary).mockRejectedValue(new Error('Lectura fallida'));
    render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await waitFor(() =>
      expect(screen.getByTestId('cudyr-indicator-footer')).toHaveTextContent('Local')
    );
    expect(screen.getByText('50/100 elegibles')).toBeVisible();
  });

  it('reuses the daily snapshot across census edits, focus changes and remounts', async () => {
    context.record = { date: '2026-10-10', lastUpdated: 'before' };
    const view = render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await waitFor(() => expect(screen.getByText(/Acum\. 2026/)).toHaveTextContent('56%'));
    expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(1);

    context.record = { ...context.record, lastUpdated: 'after-edit' };
    vi.setSystemTime(new Date('2026-10-11T04:30:00Z')); // Still October 10 in Rapa Nui.
    view.rerender(<CudyrMonthlyIndicator date="2026-10-09" />);
    fireEvent.focus(window);
    expect(screen.getByText('50/100 elegibles')).toBeVisible();
    view.unmount();
    render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await screen.findByText('50/100 elegibles');
    expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('cudyr-indicator-footer')).not.toHaveTextContent('Leyendo');
  });

  it('updates on the first finished sync, ignores later ones and starts a new Rapa Nui day', async () => {
    context.record = { date: '2026-10-10', lastUpdated: 'before' };
    const view = render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await waitFor(() => expect(screen.getByText(/Acum\. 2026/)).toHaveTextContent('56%'));

    vi.mocked(readCudyrIndicatorSummary).mockResolvedValue({
      generatedAt: '2026-10-10T20:06:00Z',
      months: {
        '2026-08': monthEntry(10, 8, '2026-08-31'),
        '2026-09': monthEntry(10, 9, '2026-09-30'),
        '2026-10': monthEntry(100, 60, '2026-10-08'),
      },
    });
    vi.setSystemTime(new Date('2026-10-10T20:06:00Z'));
    context.record = {
      date: '2026-10-10',
      rayenSync: { at: '2026-10-10T20:05:00Z', by: 'Sintético', status: 'applied' },
    };
    view.rerender(<CudyrMonthlyIndicator date="2026-10-10" />);
    expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(1);

    context.record = synced('2026-10-10T20:05:00Z');
    view.rerender(<CudyrMonthlyIndicator date="2026-10-10" />);
    await screen.findByText('60/100 elegibles');
    expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(2);

    vi.setSystemTime(new Date('2026-10-10T22:01:00Z'));
    context.record = synced('2026-10-10T22:00:00Z');
    view.rerender(<CudyrMonthlyIndicator date="2026-10-10" />);
    view.unmount();
    const reopened = render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await screen.findByText('60/100 elegibles');
    expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(2);

    vi.setSystemTime(new Date('2026-10-11T05:01:00Z')); // Next clinical day.
    fireEvent.focus(window);
    await waitFor(() => expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(3));
    reopened.unmount();
  });

  it('updates the previous month when the first-day sync archives its final night', async () => {
    vi.setSystemTime(new Date('2026-10-01T20:00:00Z'));
    context.record = { date: '2026-10-01' };
    const view = render(<CudyrMonthlyIndicator date="2026-10-01" />);
    await waitFor(() => expect(screen.getByText(/Acum\. 2026/)).toHaveTextContent('85%'));
    expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(1);

    vi.mocked(readCudyrIndicatorSummary).mockResolvedValue({
      generatedAt: '2026-10-01T20:06:00Z',
      months: {
        '2026-08': monthEntry(10, 8, '2026-08-31'),
        '2026-09': monthEntry(10, 10, '2026-09-30'),
      },
    });
    vi.setSystemTime(new Date('2026-10-01T20:06:00Z'));
    context.record = { ...synced('2026-10-01T20:05:00Z'), date: '2026-10-01' };
    view.rerender(<CudyrMonthlyIndicator date="2026-10-01" />);
    await waitFor(() => expect(screen.getByText(/Acum\. 2026/)).toHaveTextContent('90%'));
    expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(2);
  });

  it('lazily materializes an unmaterialized prior month once and never fabricates a partial annual rate on error', async () => {
    vi.mocked(readCudyrIndicatorSummary)
      .mockResolvedValueOnce({
        generatedAt: '2026-10-10T20:00:00Z',
        months: {
          '2026-08': monthEntry(10, 8, '2026-08-31'),
          '2026-09': monthEntry(0, 0, '', 'missing'),
          '2026-10': monthEntry(100, 50, '2026-10-08'),
        },
      })
      .mockResolvedValueOnce(defaultSummary('2026-10'));
    vi.mocked(readCudyrMonthProjection).mockResolvedValue({
      policyVersion: 3,
      state: 'ready',
      month: '2026-09',
      revision: 1,
      generatedAt: '2026-10-10T20:00:01Z',
      days: {},
      changedDays: [],
      removedDates: [],
      readIncomplete: false,
    });

    render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await waitFor(() => expect(screen.getByText(/Acum\. 2026/)).toHaveTextContent('56%'));
    expect(readCudyrMonthProjection).toHaveBeenCalledWith(
      { month: '2026-09', detail: 'control' },
      expect.any(Object),
      expect.objectContaining({ onResponse: expect.any(Function) })
    );
  });

  it('does not publish an annual percentage when a monthly summary is partial', async () => {
    vi.mocked(readCudyrIndicatorSummary).mockResolvedValue({
      generatedAt: '2026-10-10T20:00:00Z',
      months: {
        '2026-08': monthEntry(10, 8, '2026-08-31'),
        '2026-09': monthEntry(0, 0, '', 'partial'),
        '2026-10': monthEntry(100, 50, '2026-10-08'),
      },
    });
    render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await waitFor(() => expect(screen.getByText(/Acum\. 2026/)).toHaveTextContent('No disponible'));
    expect(screen.getByText('50/100 elegibles')).toBeVisible();
    expect(screen.getByText(/Acum\. 2026/)).not.toHaveTextContent('50%');
  });

  it('clears displayed summaries immediately on session change and follows the census month', async () => {
    const view = render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await screen.findByText('50/100 elegibles');
    generation += 'new';
    act(() => admitSyntheticSession('owner-a', generation));
    vi.mocked(readCudyrIndicatorSummary).mockResolvedValue({
      generatedAt: '2026-10-10T20:00:00Z',
      months: {
        '2026-08': monthEntry(2, 1, '2026-08-31'),
        '2026-09': monthEntry(2, 1, '2026-09-30'),
      },
    });
    view.rerender(<CudyrMonthlyIndicator date="2026-09-30" />);
    expect(screen.queryByText('50/100 elegibles')).not.toBeInTheDocument();
    await screen.findByText('1/2 elegibles');
    expect(screen.getByRole('combobox')).toHaveValue('2026-09');
  });

  it('aborts obsolete in-flight requests when switching months quickly or unmounting', async () => {
    vi.setSystemTime(new Date('2027-04-10T20:00:00Z'));
    const guards: Array<{ check: () => void }> = [];
    vi.mocked(readCudyrIndicatorSummary).mockImplementation((_month, guard) => {
      guards.push(guard);
      return new Promise(() => {});
    });
    const view = render(<CudyrMonthlyIndicator date="2027-04-10" />);
    await waitFor(() => expect(guards).toHaveLength(1));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '2027-02' } });
    await waitFor(() => expect(guards).toHaveLength(2));
    expect(() => guards[0].check()).toThrow();
    view.unmount();
    expect(() => guards[1].check()).toThrow();
  });

  it('handles an open first day without reading or including it in the annual denominator', async () => {
    vi.setSystemTime(new Date('2026-08-01T20:00:00Z'));
    render(<CudyrMonthlyIndicator date="2026-08-01" />);
    expect(screen.getByText('Sin días cerrados')).toBeVisible();
    expect(screen.getByText(/Acum\. 2026/)).not.toHaveTextContent('Leyendo');
    expect(readCudyrIndicatorSummary).not.toHaveBeenCalled();
  });

  it('refreshes across the 12:00 Rapa Nui noon deadline and stops cleanly if a prior month stays missing', async () => {
    expect(clinicalIndicatorSlot(new Date('2026-10-10T16:58:00Z'))).toBe('2026-10-10:am');
    expect(clinicalIndicatorSlot(new Date('2026-10-10T17:02:00Z'))).toBe('2026-10-10:pm');

    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      vi.setSystemTime(new Date('2026-10-10T16:58:00Z'));
      vi.mocked(readCudyrIndicatorSummary)
        .mockResolvedValueOnce({
          generatedAt: '2026-10-10T16:58:00Z',
          months: {
            '2026-08': monthEntry(10, 8, '2026-08-31'),
            '2026-09': monthEntry(10, 10, '2026-09-30'),
            '2026-10': monthEntry(20, 10, '2026-10-08'),
          },
        })
        .mockResolvedValueOnce({
          generatedAt: '2026-10-10T17:02:00Z',
          months: {
            '2026-08': monthEntry(10, 8, '2026-08-31'),
            '2026-09': monthEntry(10, 10, '2026-09-30'),
            '2026-10': monthEntry(30, 24, '2026-10-09'),
          },
        });
      const firstView = render(<CudyrMonthlyIndicator date="2026-10-10" />);
      await act(async () => {});
      expect(screen.getByText('10/20 elegibles')).toBeVisible();
      expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(1);

      await act(async () => {
        vi.advanceTimersByTime(4 * 60 * 1000);
      });
      await act(async () => {});
      expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(2);
      expect(screen.getByText('24/30 elegibles')).toBeVisible();
      firstView.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-fetches when shared cache broadcasts a revalidation event', async () => {
    render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await screen.findByText('50/100 elegibles');
    expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(1);

    vi.mocked(readCudyrIndicatorSummary).mockResolvedValueOnce({
      generatedAt: '2026-10-10T20:05:00Z',
      months: {
        '2026-08': monthEntry(10, 8, '2026-08-31'),
        '2026-09': monthEntry(10, 9, '2026-09-30'),
        '2026-10': monthEntry(100, 75, '2026-10-08'),
      },
    });
    act(() => {
      cudyrReportCache(loadCudyrReport, `owner-a:${generation}`, true).requireVerification({
        notifyConsumers: true,
      });
    });
    await screen.findByText('75/100 elegibles');
    expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(2);
  });

  it('evicts stale freshness on missing/partial replies while preserving the last good summary visibly local', async () => {
    const view = render(<CudyrMonthlyIndicator date="2026-09-30" />);
    await screen.findByText('9/10 elegibles');

    // Navigate to October where server now reports September as partial.
    vi.mocked(readCudyrIndicatorSummary).mockResolvedValue({
      generatedAt: '2026-10-10T20:05:00Z',
      months: {
        '2026-08': monthEntry(10, 8, '2026-08-31'),
        '2026-09': monthEntry(0, 0, '', 'partial'),
        '2026-10': monthEntry(100, 50, '2026-10-08'),
      },
    });
    view.rerender(<CudyrMonthlyIndicator date="2026-10-10" />);
    await waitFor(() =>
      expect(screen.getByTestId('cudyr-indicator-footer')).toHaveTextContent('Local')
    );
    fireEvent.click(screen.getByRole('button', { name: 'Mes anterior' }));
    // Evicted stale September triggers a repair attempt while keeping 9/10 visibly local.
    await waitFor(() => expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(3));
    await waitFor(() =>
      expect(screen.getByTestId('cudyr-indicator-footer')).toHaveTextContent('Local')
    );
    expect(screen.getByText('9/10 elegibles')).toBeVisible();
  });

  it('refreshes on remount when a month was invalidated while the indicator was unmounted', async () => {
    const first = render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await screen.findByText('50/100 elegibles');
    expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(1);
    first.unmount();

    cudyrReportCache(loadCudyrReport, `owner-a:${generation}`, true).invalidateMonth('2026-10');
    vi.mocked(readCudyrIndicatorSummary).mockResolvedValueOnce({
      generatedAt: '2026-10-10T20:10:00Z',
      months: {
        '2026-08': monthEntry(10, 8, '2026-08-31'),
        '2026-09': monthEntry(10, 9, '2026-09-30'),
        '2026-10': monthEntry(100, 80, '2026-10-08'),
      },
    });
    render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await screen.findByText('80/100 elegibles');
    expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(2);
  });

  it('does not invalidate healthy selectedMonth when a prior missing month repair fails with data-loss', async () => {
    const shared = cudyrReportCache(loadCudyrReport, `owner-a:${generation}`, true);
    shared.put({
      schemaVersion: 1,
      policyVersion: 3,
      monthRevision: 2,
      from: '2026-10-01',
      to: '2026-10-31',
      generatedAt: '2026-10-10T20:00:00Z',
      rows: [],
      observations: [],
      captures: [],
      corrections: [],
      dischargeAudit: [],
      coverage: [],
      issues: [],
    });
    vi.mocked(readCudyrIndicatorSummary).mockResolvedValueOnce({
      generatedAt: '2026-10-10T20:00:00Z',
      months: {
        '2026-08': monthEntry(10, 8, '2026-08-31'),
        '2026-09': monthEntry(0, 0, '', 'missing'),
        '2026-10': monthEntry(100, 50, '2026-10-08'),
      },
    });
    vi.mocked(readCudyrMonthProjection).mockRejectedValueOnce(
      Object.assign(new Error('Respaldo dañado en sep'), { code: 'functions/data-loss' })
    );
    render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await waitFor(() => expect(readCudyrMonthProjection).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText(/Acum\. 2026/)).toHaveTextContent('No disponible'));
    expect(shared.getFullMonth('2026-10')).toBeDefined();
  });

  it('hides the previous person’s summaries immediately on session change without waiting for fetch', async () => {
    render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await screen.findByText('50/100 elegibles');
    vi.mocked(readCudyrIndicatorSummary).mockImplementation(() => new Promise(() => {}));
    act(() => admitSyntheticSession('owner-b', 'b'));
    expect(screen.queryByText('50/100 elegibles')).not.toBeInTheDocument();
  });

  it('re-reads the percentage after a page reload when the month changed since it was saved', async () => {
    const first = render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await screen.findByText('50/100 elegibles');
    first.unmount();
    // The report view then receives newer months while the census card is not on screen.
    const report = (monthRevision: number) => ({
      schemaVersion: 1 as const,
      policyVersion: 3 as const,
      monthRevision,
      from: '2026-10-01',
      to: '2026-10-31',
      generatedAt: '2026-10-10T20:00:00Z',
      rows: [],
      observations: [],
      captures: [],
      corrections: [],
      dischargeAudit: [],
      coverage: [],
      issues: [],
    });
    const shared = cudyrReportCache(loadCudyrReport, `owner-a:${generation}`, true);
    shared.put(report(1));
    shared.put(report(2));

    // F5: fresh modules over the same browser-tab storage.
    vi.resetModules();
    const session = await import('@/tests/utils/syntheticSession');
    session.admitSyntheticSession('owner-a', generation);
    const service = await import('@/services/cudyr/cudyrMonthProjectionService');
    const summary = defaultSummary('2026-10');
    vi.mocked(service.readCudyrIndicatorSummary)
      .mockReset()
      .mockResolvedValue({
        ...summary,
        months: { ...summary.months, '2026-10': monthEntry(100, 80, '2026-10-08') },
      });
    const { useCudyrYearIndicatorSummary } =
      await import('@/features/cudyr/hooks/useCudyrIndicatorRead');
    const harness = await import('@/tests/support/censusTestHarness');
    const testing = await import('@testing-library/react');
    const months = ['2026-08', '2026-09', '2026-10'];
    const now = new Date();
    const reloaded = testing.renderHook(
      () => useCudyrYearIndicatorSummary('2026-10', months, now),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <harness.CensusTestHarness
            ui={harness.createCensusTestUIValue()}
            dailyRecord={harness.createCensusTestDailyRecordValue({ record: null })}
          >
            {children}
          </harness.CensusTestHarness>
        ),
      }
    );
    await testing.waitFor(() =>
      expect(reloaded.result.current.reads['2026-10']?.summary?.categorized).toBe(80)
    );
    reloaded.unmount();
    session.clearSyntheticSession();
  });
});
