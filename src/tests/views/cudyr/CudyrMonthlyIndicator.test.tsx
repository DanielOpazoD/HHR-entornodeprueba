// @vitest-environment jsdom
import { act, fireEvent, render as renderBare, screen, waitFor } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { CudyrMonthlyIndicator } from '@/features/cudyr/public';
import { clinicalIndicatorSlot } from '@/features/cudyr/hooks/useCudyrIndicatorRead';
import type { RayenSyncMeta } from '@/types/domain/rayenSync';
import {
  readCudyrIndicatorSummary,
  readCudyrMonthProjection,
  type CudyrIndicatorSummaryReply,
} from '@/services/cudyr/cudyrMonthProjectionService';
import { cudyrReportCache } from '@/services/cudyr/cudyrReportCache';
import { loadCudyrReport } from '@/services/cudyr/cudyrReportLoader';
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
    // Single aggregate call replaces 3 separate full-month report reads!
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
    expect(screen.getByTestId('cudyr-indicator-footer')).not.toHaveTextContent('Copia local');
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
    expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(1); // Clinical save not finished yet.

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

  it('does not publish an annual percentage when a monthly summary fails', async () => {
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

  it('hides the previous person’s summaries immediately on session change without waiting for fetch', async () => {
    render(<CudyrMonthlyIndicator date="2026-10-10" />);
    await screen.findByText('50/100 elegibles');
    vi.mocked(readCudyrIndicatorSummary).mockImplementation(() => new Promise(() => {}));
    act(() => admitSyntheticSession('owner-b', 'b'));
    expect(screen.queryByText('50/100 elegibles')).not.toBeInTheDocument();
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

  it('refreshes across the 12:00 Rapa Nui noon deadline and stops cleanly when a prior month stays missing (P1-11, P2-2)', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      // 11:58 Pacific/Easter (UTC-5 in October) = 16:58Z.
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

      // Advance 4 minutes across 12:00 Rapa Nui noon -> indicator slot shifts from :am to :pm!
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

    // Persistent `missing` prior month materializes once and terminates with error (never loops).
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-10T20:00:00Z'));
    generation += 'missing-stop';
    act(() => admitSyntheticSession('owner-missing', generation));
    vi.mocked(readCudyrIndicatorSummary).mockReset();
    vi.mocked(readCudyrMonthProjection).mockReset();
    vi.mocked(readCudyrIndicatorSummary).mockResolvedValue({
      generatedAt: '2026-10-10T20:00:00Z',
      months: {
        '2026-08': monthEntry(10, 8, '2026-08-31'),
        '2026-09': monthEntry(0, 0, '', 'missing'),
        '2026-10': monthEntry(100, 50, '2026-10-08'),
      },
    });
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
    await waitFor(() => expect(screen.getByText(/Acum\. 2026/)).toHaveTextContent('No disponible'));
    expect(readCudyrMonthProjection).toHaveBeenCalledTimes(1);
    expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(2);
  });

  it('invalidates cached fresh official month when server explicitly returns missing on month switch (R13-09)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-10-10T20:00:00Z'));
      generation += 'r1309';
      act(() => admitSyntheticSession('owner-r1309', generation));
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrMonthProjection).mockReset();

      // 1. Load September first -> cached fresh as Oficial!
      vi.mocked(readCudyrIndicatorSummary).mockResolvedValueOnce({
        generatedAt: '2026-10-10T20:00:00Z',
        months: {
          '2026-08': { ...monthEntry(10, 10, '2026-08-31'), quality: 'Oficial' },
          '2026-09': { ...monthEntry(20, 20, '2026-09-30'), quality: 'Oficial' },
        },
      });
      const view = render(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(screen.getByText('20/20 elegibles')).toBeVisible());

      // 2. Navigate to October -> server explicitly reports September as `missing` (even after materialize)!
      const missingSepReply: CudyrIndicatorSummaryReply = {
        generatedAt: '2026-10-10T20:01:00Z',
        months: {
          '2026-08': { ...monthEntry(10, 10, '2026-08-31'), quality: 'Oficial' },
          '2026-09': monthEntry(0, 0, '', 'missing'),
          '2026-10': { ...monthEntry(10, 10, '2026-10-09'), quality: 'Oficial' },
        },
      };
      vi.mocked(readCudyrIndicatorSummary)
        .mockResolvedValueOnce(missingSepReply)
        .mockResolvedValueOnce(missingSepReply);
      vi.mocked(readCudyrMonthProjection).mockResolvedValueOnce({
        policyVersion: 3,
        state: 'ready',
        month: '2026-09',
        revision: 1,
        generatedAt: '2026-10-10T20:01:01Z',
        days: {},
        changedDays: [],
        removedDates: [],
        readIncomplete: true,
      });

      view.rerender(<CudyrMonthlyIndicator date="2026-10-10" />);
      await waitFor(() => expect(screen.getByText(/Acum\. 2026/)).toHaveTextContent(/Local/));
      expect(screen.getByText(/Acum\. 2026/)).not.toHaveTextContent(/Oficial/i);
      view.unmount();

      // R14-05: When prior month returns `missing` and async materialization throws `data-loss`,
      // `sessionStorage` MUST ALREADY have degraded that month before recovery failed so navigating
      // back to September NEVER displays a stale fresh `Oficial` 100%!
      generation += 'r1405';
      act(() => admitSyntheticSession('owner-r1405', generation));
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrMonthProjection).mockReset();
      vi.mocked(readCudyrIndicatorSummary)
        .mockResolvedValueOnce({
          generatedAt: '2026-10-10T20:00:00Z',
          months: {
            '2026-08': { ...monthEntry(10, 10, '2026-08-31'), quality: 'Oficial' },
            '2026-09': { ...monthEntry(20, 20, '2026-09-30'), quality: 'Oficial' },
          },
        })
        .mockResolvedValueOnce(missingSepReply)
        .mockRejectedValueOnce(new Error('Offline on return'));
      vi.mocked(readCudyrMonthProjection).mockRejectedValueOnce(
        Object.assign(new Error('Missing rev'), { code: 'functions/data-loss' })
      );
      const view1405 = render(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(screen.getByText('20/20 elegibles')).toBeVisible());
      view1405.rerender(<CudyrMonthlyIndicator date="2026-10-10" />);
      await waitFor(() => expect(readCudyrMonthProjection).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.getByText(/Acum\. 2026/)).toHaveTextContent(/Local/));
      expect(screen.getByText(/Acum\. 2026/)).not.toHaveTextContent(/Oficial/i);
      // Verify sessionStorage no longer holds September as fresh Oficial!
      const rawCache = JSON.parse(sessionStorage.getItem('hhr_cudyr_indicator_cache_v1') || '{}');
      expect(rawCache.entries?.['2026-09']?.day).toBe('');
      expect(rawCache.entries?.['2026-09']?.summary?.quality).toBe('Provisional');
      // Navigating back to September MUST re-query (never trusting stale Oficial cache)!
      view1405.rerender(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(3));
      expect(screen.getByText(/Acum\. 2026/)).toHaveTextContent(/Local/);
      view1405.unmount();

      // R15-08: When November returns September updated to 5/20 Provisional AND October missing,
      // and October's materialization throws `data-loss`, navigating back to September MUST show
      // the updated 5/20 Provisional (NOT stale cached 20/20 Oficial)!
      vi.setSystemTime(new Date('2026-11-10T20:00:00Z'));
      generation += 'r1508';
      act(() => admitSyntheticSession('owner-r1508', generation));
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrMonthProjection).mockReset();
      vi.mocked(readCudyrIndicatorSummary)
        .mockResolvedValueOnce({
          generatedAt: '2026-11-10T20:00:00Z',
          months: {
            '2026-08': { ...monthEntry(10, 10, '2026-08-31'), quality: 'Oficial' },
            '2026-09': { ...monthEntry(20, 20, '2026-09-30'), quality: 'Oficial' },
          },
        })
        .mockResolvedValueOnce({
          generatedAt: '2026-11-10T20:01:00Z',
          months: {
            '2026-08': { ...monthEntry(10, 10, '2026-08-31'), quality: 'Oficial' },
            '2026-09': { ...monthEntry(20, 5, '2026-09-30'), quality: 'Provisional' },
            '2026-10': monthEntry(0, 0, '', 'missing'),
            '2026-11': { ...monthEntry(10, 10, '2026-11-09'), quality: 'Provisional' },
          },
        });
      vi.mocked(readCudyrMonthProjection).mockRejectedValueOnce(
        Object.assign(new Error('Missing oct rev'), { code: 'functions/data-loss' })
      );
      const view1508 = render(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(screen.getByText('20/20 elegibles')).toBeVisible());
      view1508.rerender(<CudyrMonthlyIndicator date="2026-11-10" />);
      await waitFor(() => expect(readCudyrMonthProjection).toHaveBeenCalledTimes(1));
      // Navigating back to September MUST show updated 5/20 Provisional immediately (not 20/20 Oficial)!
      view1508.rerender(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(screen.getByText('5/20 elegibles')).toBeVisible());
      const rawCache1508 = JSON.parse(
        sessionStorage.getItem('hhr_cudyr_indicator_cache_v1') || '{}'
      );
      expect(rawCache1508.entries?.['2026-09']?.summary?.categorized).toBe(5);
      expect(rawCache1508.entries?.['2026-09']?.summary?.quality).toBe('Provisional');
      view1508.unmount();

      // R17-09: Tampered `percentage: 900` inside `sessionStorage` with valid `8/10` counters
      // MUST be ignored and re-fetched from server so monthly & annual never diverge!
      vi.setSystemTime(new Date('2026-09-30T15:00:00Z'));
      generation += 'r1709';
      act(() => admitSyntheticSession('owner-r1709', generation));
      sessionStorage.setItem(
        'hhr_cudyr_indicator_cache_v1',
        JSON.stringify({
          scope: `owner-r1709:${generation}`,
          entries: {
            '2026-08': {
              day: '2026-09-30:am',
              firstSyncAt: '',
              summary: {
                percentage: 100,
                eligible: 10,
                categorized: 10,
                through: '2026-08-31',
                quality: 'Oficial',
              },
            },
            '2026-09': {
              day: '2026-09-30:am',
              firstSyncAt: '',
              summary: {
                percentage: 900,
                eligible: 10,
                categorized: 8,
                through: '2026-09-29',
                quality: 'Provisional',
              },
            },
          },
        })
      );
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrIndicatorSummary).mockResolvedValueOnce({
        generatedAt: '2026-09-30T15:00:00Z',
        months: {
          '2026-08': { ...monthEntry(10, 10, '2026-08-31'), quality: 'Oficial' },
          '2026-09': { ...monthEntry(10, 8, '2026-09-29'), quality: 'Provisional' },
        },
      });
      const view1709 = render(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.getByText('80%')).toBeVisible());
      expect(screen.queryByText('900%')).toBeNull();
      view1709.unmount();

      // R18-07: Tampered numeric `through: 20260929` in `sessionStorage` with valid percentage MUST
      // NOT crash `summary.through.slice(...)` and MUST re-fetch cleanly from server!
      generation += 'r1807';
      act(() => admitSyntheticSession('owner-r1807', generation));
      sessionStorage.setItem(
        'hhr_cudyr_indicator_cache_v1',
        JSON.stringify({
          scope: `owner-r1807:${generation}`,
          entries: {
            '2026-08': {
              day: '2026-09-30:am',
              firstSyncAt: '',
              summary: {
                percentage: 100,
                eligible: 10,
                categorized: 10,
                through: '2026-08-31',
                quality: 'Oficial',
              },
            },
            '2026-09': {
              day: '2026-09-30:am',
              firstSyncAt: '',
              summary: {
                percentage: 80,
                eligible: 10,
                categorized: 8,
                through: 20260929,
                quality: 'Provisional',
              },
            },
          },
        })
      );
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrIndicatorSummary).mockResolvedValueOnce({
        generatedAt: '2026-09-30T15:00:00Z',
        months: {
          '2026-08': { ...monthEntry(10, 10, '2026-08-31'), quality: 'Oficial' },
          '2026-09': { ...monthEntry(10, 8, '2026-09-29'), quality: 'Provisional' },
        },
      });
      const view1807 = render(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.getByText('80%')).toBeVisible());
      view1807.unmount();

      // R19-07: Impossible calendar date (`2026-09-31`) or out-of-month `through` (`2026-08-31`
      // inside `2026-09`) in `sessionStorage` MUST be rejected and re-fetched from server!
      generation += 'r1907';
      act(() => admitSyntheticSession('owner-r1907', generation));
      sessionStorage.setItem(
        'hhr_cudyr_indicator_cache_v1',
        JSON.stringify({
          scope: `owner-r1907:${generation}`,
          entries: {
            '2026-08': {
              day: '2026-09-30:am',
              firstSyncAt: '',
              summary: {
                percentage: 100,
                eligible: 10,
                categorized: 10,
                through: '2026-08-31',
                quality: 'Oficial',
              },
            },
            '2026-09': {
              day: '2026-09-30:am',
              firstSyncAt: '',
              summary: {
                percentage: 80,
                eligible: 10,
                categorized: 8,
                through: '2026-09-31',
                quality: 'Provisional',
              },
            },
          },
        })
      );
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrIndicatorSummary).mockResolvedValueOnce({
        generatedAt: '2026-09-30T15:00:00Z',
        months: {
          '2026-08': { ...monthEntry(10, 10, '2026-08-31'), quality: 'Oficial' },
          '2026-09': { ...monthEntry(10, 8, '2026-09-29'), quality: 'Provisional' },
        },
      });
      const view1907 = render(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.getByText(/Hasta 29\/09/)).toBeVisible());
      expect(screen.queryByText(/31\/09/)).toBeNull();
      view1907.unmount();

      // R19-02: When materializing a `missing` prior month inside `useCudyrIndicatorRead` receives
      // `readIncomplete: true`, it MUST invalidate Control's shared `cudyrReportCache` immediately!
      vi.setSystemTime(new Date('2026-10-10T20:00:00Z'));
      generation += 'r1902';
      act(() => admitSyntheticSession('owner-r1902', generation));
      const sharedCache1902 = cudyrReportCache(loadCudyrReport, `owner-r1902:${generation}`, true);
      sharedCache1902.clear();
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrMonthProjection).mockReset();
      vi.mocked(readCudyrIndicatorSummary)
        .mockResolvedValueOnce(missingSepReply)
        .mockResolvedValueOnce({
          generatedAt: '2026-10-10T20:01:00Z',
          months: {
            '2026-08': { ...monthEntry(10, 10, '2026-08-31'), quality: 'Oficial' },
            '2026-09': monthEntry(0, 0, '', 'partial'),
            '2026-10': { ...monthEntry(10, 10, '2026-10-09'), quality: 'Provisional' },
          },
        });
      vi.mocked(readCudyrMonthProjection).mockResolvedValueOnce({
        policyVersion: 3,
        state: 'ready',
        month: '2026-09',
        revision: 1,
        generatedAt: '2026-10-10T20:01:00Z',
        days: {},
        changedDays: [],
        removedDates: [],
        readIncomplete: true,
      });
      const view1902 = render(<CudyrMonthlyIndicator date="2026-10-10" />);
      await waitFor(() => expect(readCudyrMonthProjection).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(sharedCache1902.needsFullRevalidation('2026-09')).toBe(true));
      expect(sharedCache1902.incompleteInvalidatedSince('2026-09', 0)).toBe(true);
      view1902.unmount();

      // R20-02: `readCudyrIndicatorSummary` returning `partial`, `selectedMonth: missing`, or
      // rejecting with `functions/data-loss` MUST invalidate Control's shared cache immediately!
      generation += 'r2002';
      act(() => admitSyntheticSession('owner-r2002', generation));
      const sharedCache2002 = cudyrReportCache(loadCudyrReport, `owner-r2002:${generation}`, true);
      sharedCache2002.clear();
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrIndicatorSummary).mockRejectedValueOnce(
        Object.assign(new Error('Audit missing'), { code: 'functions/data-loss' })
      );
      const view2002 = render(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(sharedCache2002.needsFullRevalidation('2026-09')).toBe(true));
      view2002.unmount();

      // R20-05: A suspended `missingPrior` materialization returning `readIncomplete: true` MUST
      // NOT evict a strictly newer concurrent Policy v2 official report from `sharedCache`!
      generation += 'r2005';
      act(() => admitSyntheticSession('owner-r2005', generation));
      const sharedCache2005 = cudyrReportCache(loadCudyrReport, `owner-r2005:${generation}`, true);
      sharedCache2005.clear();
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrMonthProjection).mockReset();
      let resolveMat2005!: (v: unknown) => void;
      vi.mocked(readCudyrIndicatorSummary)
        .mockResolvedValueOnce(missingSepReply)
        .mockResolvedValueOnce({
          generatedAt: '2026-10-10T20:02:00Z',
          months: {
            '2026-08': { ...monthEntry(10, 10, '2026-08-31'), quality: 'Oficial' },
            '2026-09': { ...monthEntry(20, 20, '2026-09-30'), revision: 0, quality: 'Oficial' },
            '2026-10': { ...monthEntry(10, 10, '2026-10-09'), quality: 'Provisional' },
          },
        });
      vi.mocked(readCudyrMonthProjection).mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveMat2005 = resolve as (v: unknown) => void;
          }) as ReturnType<typeof readCudyrMonthProjection>
      );
      const view2005 = render(<CudyrMonthlyIndicator date="2026-10-10" />);
      await waitFor(() => expect(resolveMat2005).toBeTypeOf('function'));
      // Concurrent newer Policy v2 official arrives in `sharedCache` while materialization is in flight!
      sharedCache2005.put({
        schemaVersion: 1,
        policyVersion: 2,
        from: '2026-09-01',
        to: '2026-09-30',
        generatedAt: '2026-10-10T20:01:30Z',
        officialSnapshot: { version: 'v2-newer-2005', savedAt: '2026-10-10T20:01:30Z' },
        rows: [],
        coverage: [],
        observations: [],
        captures: [],
        corrections: [],
        dischargeAudit: [],
        issues: [],
      });
      resolveMat2005({
        policyVersion: 3,
        state: 'ready',
        month: '2026-09',
        revision: 1,
        generatedAt: '2026-10-10T20:01:00Z',
        days: {},
        changedDays: [],
        removedDates: [],
        readIncomplete: true,
      });
      await waitFor(() => expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(2));
      expect(sharedCache2005.getFullMonth('2026-09')?.policyVersion).toBe(2);
      expect(sharedCache2005.getFullMonth('2026-09')?.officialSnapshot?.version).toBe(
        'v2-newer-2005'
      );
      view2005.unmount();

      // R21-02: When ONLY a combined Sep-Oct entry exists in `sharedCache` (no single-month Sep)
      // and indicator returns `2026-09: missing`, `hasCachedMonth('2026-09')` MUST invalidate Sep!
      generation += 'r2102';
      act(() => admitSyntheticSession('owner-r2102', generation));
      const sharedCache2102 = cudyrReportCache(loadCudyrReport, `owner-r2102:${generation}`, true);
      sharedCache2102.clear();
      sharedCache2102.put({
        schemaVersion: 1,
        policyVersion: 3,
        from: '2026-09-30',
        to: '2026-10-01',
        generatedAt: '2026-10-10T20:00:00Z',
        officialMonths: ['2026-09'],
        officialMonthVersions: { '2026-09': 'off-v3-sep' },
        monthRevisions: { '2026-09': 5, '2026-10': 1 },
        rows: [],
        coverage: [],
        observations: [],
        captures: [],
        corrections: [],
        dischargeAudit: [],
        issues: [],
      });
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrMonthProjection).mockReset();
      vi.mocked(readCudyrIndicatorSummary).mockResolvedValueOnce(missingSepReply);
      vi.mocked(readCudyrMonthProjection).mockRejectedValueOnce(new Error('Offline'));
      const view2102 = render(<CudyrMonthlyIndicator date="2026-10-10" />);
      await waitFor(() => expect(readCudyrMonthProjection).toHaveBeenCalledTimes(1));
      expect(sharedCache2102.needsFullRevalidation('2026-09')).toBe(true);
      expect(sharedCache2102.get('2026-09-30', '2026-10-01')?.officialMonths).toBeUndefined();
      view2102.unmount();

      // R21-03: Prior-month `data-loss` during `missingPrior` MUST NOT invalidate healthy
      // `selectedMonth` (`2026-10`), AND MUST NOT displace a strictly newer concurrent Policy v2!
      generation += 'r2103';
      act(() => admitSyntheticSession('owner-r2103', generation));
      const sharedCache2103 = cudyrReportCache(loadCudyrReport, `owner-r2103:${generation}`, true);
      sharedCache2103.clear();
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrMonthProjection).mockReset();
      vi.mocked(readCudyrIndicatorSummary).mockResolvedValueOnce(missingSepReply);
      vi.mocked(readCudyrMonthProjection).mockRejectedValueOnce(
        Object.assign(new Error('Sep corrupt'), { code: 'functions/data-loss' })
      );
      const view2103a = render(<CudyrMonthlyIndicator date="2026-10-10" />);
      await waitFor(() => expect(sharedCache2103.needsFullRevalidation('2026-09')).toBe(true));
      expect(sharedCache2103.needsFullRevalidation('2026-10')).toBe(false);
      view2103a.unmount();

      // Part B: Suspended `missingPrior` `data-loss` MUST NOT invalidate a newer concurrent v2!
      sharedCache2103.clear();
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrMonthProjection).mockReset();
      let rejectMat2103!: (err: unknown) => void;
      vi.mocked(readCudyrIndicatorSummary).mockResolvedValueOnce(missingSepReply);
      vi.mocked(readCudyrMonthProjection).mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectMat2103 = reject;
          }) as ReturnType<typeof readCudyrMonthProjection>
      );
      const view2103b = render(<CudyrMonthlyIndicator date="2026-10-10" />);
      await waitFor(() => expect(rejectMat2103).toBeTypeOf('function'));
      sharedCache2103.put({
        schemaVersion: 1,
        policyVersion: 2,
        from: '2026-09-01',
        to: '2026-09-30',
        generatedAt: '2026-10-10T20:01:30Z',
        officialSnapshot: { version: 'v2-newer-2103', savedAt: '2026-10-10T20:01:30Z' },
        rows: [],
        coverage: [],
        observations: [],
        captures: [],
        corrections: [],
        dischargeAudit: [],
        issues: [],
      });
      rejectMat2103(Object.assign(new Error('Late data-loss'), { code: 'functions/data-loss' }));
      await waitFor(() => expect(screen.getByText(/Acum\. 2026/)).toBeVisible());
      expect(sharedCache2103.needsFullRevalidation('2026-09')).toBe(false);
      expect(sharedCache2103.getFullMonth('2026-09')?.officialSnapshot?.version).toBe(
        'v2-newer-2103'
      );
      view2103b.unmount();

      // R22-06: Suspended `missingPrior` `data-loss` MUST NOT invalidate a newer concurrent Policy v2
      // even after its single-month entry is evicted by LRU and ONLY a combined Sep-Oct entry holds it!
      generation += 'r2206';
      act(() => admitSyntheticSession('owner-r2206', generation));
      const sharedCache2206 = cudyrReportCache(loadCudyrReport, `owner-r2206:${generation}`, true);
      sharedCache2206.clear();
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrMonthProjection).mockReset();
      let rejectMat2206!: (err: unknown) => void;
      vi.mocked(readCudyrIndicatorSummary).mockResolvedValueOnce(missingSepReply);
      vi.mocked(readCudyrMonthProjection).mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectMat2206 = reject;
          }) as ReturnType<typeof readCudyrMonthProjection>
      );
      const view2206 = render(<CudyrMonthlyIndicator date="2026-10-10" />);
      await waitFor(() => expect(rejectMat2206).toBeTypeOf('function'));
      // Install Sep v2 + combined Sep-Oct holding Sep v2, then evict single-month Sep via 11 puts.
      sharedCache2206.put({
        schemaVersion: 1,
        policyVersion: 2,
        from: '2026-09-01',
        to: '2026-09-30',
        generatedAt: '2026-10-10T20:02:00Z',
        officialSnapshot: { version: 'v2-comb-2206', savedAt: '2026-10-10T20:02:00Z' },
        rows: [],
        coverage: [],
        observations: [],
        captures: [],
        corrections: [],
        dischargeAudit: [],
        issues: [],
      });
      sharedCache2206.put({
        schemaVersion: 1,
        policyVersion: 3,
        from: '2026-09-30',
        to: '2026-10-01',
        generatedAt: '2026-10-10T20:02:05Z',
        officialMonths: ['2026-09'],
        officialMonthVersions: { '2026-09': 'v2-comb-2206' },
        monthRevisions: { '2026-10': 1 },
        rows: [],
        coverage: [],
        observations: [],
        captures: [],
        corrections: [],
        dischargeAudit: [],
        issues: [],
      });
      for (let k = 1; k <= 11; k += 1) {
        const m = `2025-${String(k).padStart(2, '0')}`;
        sharedCache2206.put({
          schemaVersion: 1,
          policyVersion: 3,
          from: `${m}-01`,
          to: `${m}-28`,
          generatedAt: '2026-10-10T20:02:10Z',
          monthRevision: 1,
          rows: [],
          coverage: [],
          observations: [],
          captures: [],
          corrections: [],
          dischargeAudit: [],
          issues: [],
        });
      }
      expect(sharedCache2206.getFullMonth('2026-09')).toBeUndefined();
      rejectMat2206(
        Object.assign(new Error('Late sep data-loss'), { code: 'functions/data-loss' })
      );
      await waitFor(() => expect(screen.getByText(/Acum\. 2026/)).toBeVisible());
      expect(sharedCache2206.needsFullRevalidation('2026-09')).toBe(false);
      expect(
        sharedCache2206.get('2026-09-30', '2026-10-01')?.officialMonthVersions?.['2026-09']
      ).toBe('v2-comb-2206');
      view2206.unmount();

      // R23-06: Invalidating August (`2026-08`) when ONLY a combined Aug(v3)-Sep(v2) entry remains
      // MUST NOT erase September's concurrent Policy v2 protection!
      generation += 'r2306';
      act(() => admitSyntheticSession('owner-r2306', generation));
      const sharedCache2306 = cudyrReportCache(loadCudyrReport, `owner-r2306:${generation}`, true);
      sharedCache2306.clear();
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrMonthProjection).mockReset();
      let resolveSummary2306!: (v: unknown) => void;
      vi.mocked(readCudyrIndicatorSummary).mockImplementationOnce(
        () =>
          new Promise<unknown>(resolve => {
            resolveSummary2306 = resolve;
          }) as ReturnType<typeof readCudyrIndicatorSummary>
      );
      vi.mocked(readCudyrMonthProjection).mockRejectedValue(new Error('Offline'));
      const view2306 = render(<CudyrMonthlyIndicator date="2026-09-15" />);
      await waitFor(() => expect(resolveSummary2306).toBeTypeOf('function'));
      const seqBefore2306 = sharedCache2306.currentSeq();
      sharedCache2306.put({
        schemaVersion: 1,
        policyVersion: 3,
        from: '2026-08-31',
        to: '2026-09-01',
        generatedAt: '2026-09-15T20:00:00Z',
        officialMonths: ['2026-08', '2026-09'],
        officialMonthVersions: { '2026-08': 'off-v3-aug', '2026-09': 'v2-sep-2306' },
        monthRevisions: { '2026-08': 4 },
        rows: [],
        coverage: [],
        observations: [],
        captures: [],
        corrections: [],
        dischargeAudit: [],
        issues: [],
      });
      for (let k = 1; k <= 11; k += 1) {
        const m = `2024-${String(k).padStart(2, '0')}`;
        sharedCache2306.put({
          schemaVersion: 1,
          policyVersion: 3,
          from: `${m}-01`,
          to: `${m}-28`,
          generatedAt: '2026-09-15T20:01:00Z',
          monthRevision: 1,
          rows: [],
          coverage: [],
          observations: [],
          captures: [],
          corrections: [],
          dischargeAudit: [],
          issues: [],
        });
      }
      resolveSummary2306({
        generatedAt: '2026-09-15T20:02:00Z',
        months: {
          ...Object.fromEntries(
            ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07'].map(m => [
              m,
              {
                state: 'ready',
                revision: 1,
                eligible: 0,
                categorized: 0,
                through: `${m}-28`,
                quality: 'Provisional',
                pendingDays: 0,
                reviewDays: 0,
              },
            ])
          ),
          '2026-08': {
            state: 'missing',
            revision: 0,
            eligible: 0,
            categorized: 0,
            through: null,
            quality: 'Provisional',
            pendingDays: 0,
            reviewDays: 0,
          },
          '2026-09': {
            state: 'missing',
            revision: 0,
            eligible: 0,
            categorized: 0,
            through: null,
            quality: 'Provisional',
            pendingDays: 0,
            reviewDays: 0,
          },
        },
      });
      await waitFor(() => expect(sharedCache2306.needsFullRevalidation('2026-08')).toBe(true));
      expect(sharedCache2306.needsFullRevalidation('2026-09')).toBe(false);
      expect(sharedCache2306.hasNewerPolicyV2Since('2026-09', seqBefore2306)).toBe(true);
      view2306.unmount();

      // R24-03: Authoritative Policy v3 revision observed by the indicator (`revision: 6`,
      // provisional) MUST be registered in shared `monthWatermarks` so a suspended stale rev 5
      // official read is rejected!
      generation += 'r2403';
      act(() => admitSyntheticSession('owner-r2403', generation));
      const sharedCache2403 = cudyrReportCache(loadCudyrReport, `owner-r2403:${generation}`, true);
      sharedCache2403.clear();
      const seqBefore2403 = sharedCache2403.currentSeq();
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrMonthProjection).mockReset();
      vi.mocked(readCudyrIndicatorSummary).mockResolvedValueOnce({
        generatedAt: '2026-10-10T20:00:00Z',
        months: {
          ...Object.fromEntries(
            [
              '2026-01',
              '2026-02',
              '2026-03',
              '2026-04',
              '2026-05',
              '2026-06',
              '2026-07',
              '2026-08',
              '2026-10',
            ].map(m => [
              m,
              {
                state: 'ready',
                revision: 1,
                eligible: 0,
                categorized: 0,
                through: `${m}-28`,
                quality: 'Provisional',
                pendingDays: 0,
                reviewDays: 0,
              },
            ])
          ),
          '2026-09': {
            state: 'ready',
            revision: 6,
            eligible: 0,
            categorized: 0,
            through: '2026-09-30',
            quality: 'Provisional',
            pendingDays: 0,
            reviewDays: 0,
          },
        },
      });
      const view2403 = render(<CudyrMonthlyIndicator date="2026-10-10" />);
      await waitFor(() =>
        expect(sharedCache2403.getMonthWatermark('2026-09')?.monthRevision).toBe(6)
      );
      const stalePut2403 = sharedCache2403.put(
        {
          schemaVersion: 1,
          policyVersion: 3,
          monthRevision: 5,
          from: '2026-09-01',
          to: '2026-09-30',
          generatedAt: '2026-10-10T19:59:00Z',
          officialSnapshot: { version: 'off-v3-5', savedAt: '2026-10-10T19:59:00Z' },
          rows: [],
          coverage: [],
          observations: [],
          captures: [],
          corrections: [],
          dischargeAudit: [],
          issues: [],
        },
        { startedAtSeq: seqBefore2403 }
      );
      expect(stalePut2403).toEqual({ accepted: false, supersededByWatermark: true });
      view2403.unmount();

      // R24-04: Even after 12 LRU inserts evict September's payload from `reports`, an October
      // indicator reporting `2026-09: missing` MUST still invalidate September via `monthWatermarks`
      // so any mounted/visible September official drops officiality & locks revalidation!
      generation += 'r2404';
      act(() => admitSyntheticSession('owner-r2404', generation));
      const sharedCache2404 = cudyrReportCache(loadCudyrReport, `owner-r2404:${generation}`, true);
      sharedCache2404.clear();
      sharedCache2404.put({
        schemaVersion: 1,
        policyVersion: 3,
        monthRevision: 4,
        from: '2026-09-01',
        to: '2026-09-30',
        generatedAt: '2026-10-10T19:00:00Z',
        officialSnapshot: { version: 'off-v3-4', savedAt: '2026-10-10T19:00:00Z' },
        rows: [],
        coverage: [],
        observations: [],
        captures: [],
        corrections: [],
        dischargeAudit: [],
        issues: [],
      });
      for (let k = 1; k <= 12; k += 1) {
        const m = `2023-${String(k).padStart(2, '0')}`;
        sharedCache2404.put({
          schemaVersion: 1,
          policyVersion: 3,
          monthRevision: 1,
          from: `${m}-01`,
          to: `${m}-28`,
          generatedAt: '2026-10-10T19:05:00Z',
          rows: [],
          coverage: [],
          observations: [],
          captures: [],
          corrections: [],
          dischargeAudit: [],
          issues: [],
        });
      }
      expect(sharedCache2404.getFullMonth('2026-09')).toBeUndefined();
      const observedReasons: string[] = [];
      const unsub2404 = sharedCache2404.subscribeInvalidation((m, reason) => {
        if (m === '2026-09') observedReasons.push(reason);
      });
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrMonthProjection).mockReset();
      vi.mocked(readCudyrIndicatorSummary).mockResolvedValueOnce(missingSepReply);
      vi.mocked(readCudyrMonthProjection).mockRejectedValueOnce(new Error('Offline'));
      const view2404 = render(<CudyrMonthlyIndicator date="2026-10-10" />);
      await waitFor(() => expect(sharedCache2404.needsFullRevalidation('2026-09')).toBe(true));
      expect(observedReasons).toContain('incomplete');
      unsub2404();
      view2404.unmount();

      // R25-03: A delayed older indicator summary (rev 5 official) MUST NOT overwrite React state or
      // `sessionStorage` as fresh/official when shared `monthWatermarks` already advanced to rev 6!
      generation += 'r2503';
      act(() => admitSyntheticSession('owner-r2503', generation));
      const sharedCache2503 = cudyrReportCache(loadCudyrReport, `owner-r2503:${generation}`, true);
      sharedCache2503.clear();
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrMonthProjection).mockReset();
      let resolveSummary2503!: (v: unknown) => void;
      const rev5StaleReply2503 = {
        generatedAt: '2026-09-30T20:00:00Z',
        months: {
          ...Object.fromEntries(
            [
              '2026-01',
              '2026-02',
              '2026-03',
              '2026-04',
              '2026-05',
              '2026-06',
              '2026-07',
              '2026-08',
            ].map(m => [
              m,
              {
                state: 'ready' as const,
                revision: 1,
                eligible: 0,
                categorized: 0,
                through: `${m}-28`,
                quality: 'Provisional' as const,
                pendingDays: 0,
                reviewDays: 0,
              },
            ])
          ),
          '2026-09': {
            state: 'ready' as const,
            revision: 5,
            eligible: 10,
            categorized: 9,
            through: '2026-09-30',
            quality: 'Oficial' as const,
            pendingDays: 0,
            reviewDays: 0,
          },
        },
      };
      vi.mocked(readCudyrIndicatorSummary)
        .mockImplementationOnce(
          () =>
            new Promise<unknown>(resolve => {
              resolveSummary2503 = resolve;
            }) as ReturnType<typeof readCudyrIndicatorSummary>
        )
        // Call 2 (triggered live by R28-03 external refresh) also receives stale rev 5 -> MUST be rejected by `applyIndicatorReply`!
        .mockResolvedValueOnce(rev5StaleReply2503)
        // Call 3 (on remount) receives fresh rev 6 provisional (80%) -> MUST succeed!
        .mockResolvedValueOnce({
          ...rev5StaleReply2503,
          generatedAt: '2026-09-30T20:05:00Z',
          months: {
            ...rev5StaleReply2503.months,
            '2026-09': {
              state: 'ready',
              revision: 6,
              eligible: 10,
              categorized: 8,
              through: '2026-09-30',
              quality: 'Provisional',
              pendingDays: 0,
              reviewDays: 0,
            },
          },
        });
      const view2503 = render(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(resolveSummary2503).toBeTypeOf('function'));
      // Concurrently advance watermark to rev 6 provisional before the delayed rev 5 official arrives!
      act(() => {
        sharedCache2503.observeAuthoritativeV3Revision('2026-09', 6, false);
      });
      await act(async () => {
        resolveSummary2503(rev5StaleReply2503);
      });
      await waitFor(() => expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(2));
      await waitFor(() =>
        expect(view2503.container.textContent).toContain('No se pudo leer CUDYR')
      );
      expect(view2503.container.textContent).not.toContain('90%');
      const saved2503 = JSON.parse(sessionStorage.getItem('hhr_cudyr_indicator_cache_v1') || '{}');
      expect(saved2503?.entries?.['2026-09']?.summary?.quality).not.toBe('Oficial');
      view2503.unmount();
      // Remount MUST re-query Firebase (not serve stale 90% Oficial from sessionStorage) and render 80%!
      const remount2503 = render(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(3));
      await waitFor(() => expect(remount2503.container.textContent).toContain('80%'));
      remount2503.unmount();

      // R26-03: Delayed older Policy v3 `Oficial` indicator reply (rev 5, 90%) arriving AFTER a
      // concurrent Policy v2 official closure was installed MUST be rejected as stale (neither
      // rendered as 90% Oficial nor stored as fresh Oficial in sessionStorage)!
      generation += 'r2603';
      act(() => admitSyntheticSession('owner-r2603', generation));
      const sharedCache2603 = cudyrReportCache(loadCudyrReport, `owner-r2603:${generation}`, true);
      sharedCache2603.clear();
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrMonthProjection).mockReset();
      let resolveSummary2603!: (v: unknown) => void;
      vi.mocked(readCudyrIndicatorSummary).mockImplementationOnce(
        () =>
          new Promise<unknown>(resolve => {
            resolveSummary2603 = resolve;
          }) as ReturnType<typeof readCudyrIndicatorSummary>
      );
      const view2603 = render(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(resolveSummary2603).toBeTypeOf('function'));
      // Concurrent Policy v2 official closure arrives in shared cache BEFORE the old v3 official reply!
      sharedCache2603.put({
        schemaVersion: 1,
        policyVersion: 2,
        from: '2026-09-01',
        to: '2026-09-30',
        generatedAt: '2026-09-30T20:02:00Z',
        officialSnapshot: { version: 'v2-conc-2603', savedAt: '2026-09-30T20:02:00Z' },
        rows: [],
        coverage: [],
        observations: [],
        captures: [],
        corrections: [],
        dischargeAudit: [],
        issues: [],
      });
      resolveSummary2603({
        generatedAt: '2026-09-30T20:00:00Z',
        months: {
          ...Object.fromEntries(
            [
              '2026-01',
              '2026-02',
              '2026-03',
              '2026-04',
              '2026-05',
              '2026-06',
              '2026-07',
              '2026-08',
            ].map(m => [
              m,
              {
                state: 'ready',
                revision: 1,
                eligible: 0,
                categorized: 0,
                through: `${m}-28`,
                quality: 'Provisional',
                pendingDays: 0,
                reviewDays: 0,
              },
            ])
          ),
          '2026-09': {
            state: 'ready',
            revision: 5,
            eligible: 10,
            categorized: 9,
            through: '2026-09-30',
            quality: 'Oficial',
            pendingDays: 0,
            reviewDays: 0,
          },
        },
      });
      await waitFor(() => expect(view2603.container.textContent).not.toContain('90%'));
      const saved2603 = JSON.parse(sessionStorage.getItem('hhr_cudyr_indicator_cache_v1') || '{}');
      expect(saved2603?.entries?.['2026-09']?.summary?.quality).not.toBe('Oficial');
      expect(sharedCache2603.getMonthWatermark('2026-09')?.policyVersion).toBe(2);
      view2603.unmount();

      // R26-04: Remounting indicator after shared cache advanced from rev 5 Oficial (90%) to rev 6
      // Provisional MUST NOT reuse stale 90% Oficial from indicator session cache — MUST re-query
      // Firebase and degrade stale Oficial quality immediately!
      generation += 'r2604';
      act(() => admitSyntheticSession('owner-r2604', generation));
      const sharedCache2604 = cudyrReportCache(loadCudyrReport, `owner-r2604:${generation}`, true);
      sharedCache2604.clear();
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrMonthProjection).mockReset();
      const baseOtherMonths2604 = Object.fromEntries(
        [
          '2026-01',
          '2026-02',
          '2026-03',
          '2026-04',
          '2026-05',
          '2026-06',
          '2026-07',
          '2026-08',
        ].map(m => [
          m,
          {
            state: 'ready' as const,
            revision: 1,
            eligible: 0,
            categorized: 0,
            through: `${m}-28`,
            quality: 'Provisional' as const,
            pendingDays: 0,
            reviewDays: 0,
          },
        ])
      );
      vi.mocked(readCudyrIndicatorSummary)
        .mockResolvedValueOnce({
          generatedAt: '2026-09-30T20:00:00Z',
          months: {
            ...baseOtherMonths2604,
            '2026-09': {
              state: 'ready',
              revision: 5,
              eligible: 10,
              categorized: 9,
              through: '2026-09-30',
              quality: 'Oficial',
              pendingDays: 0,
              reviewDays: 0,
            },
          },
        })
        .mockResolvedValueOnce({
          generatedAt: '2026-09-30T20:05:00Z',
          months: {
            ...baseOtherMonths2604,
            '2026-09': {
              state: 'ready',
              revision: 6,
              eligible: 10,
              categorized: 7,
              through: '2026-09-30',
              quality: 'Provisional',
              pendingDays: 1,
              reviewDays: 0,
            },
          },
        });
      const firstMount2604 = render(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(firstMount2604.container.textContent).toContain('90%'));
      firstMount2604.unmount();
      // Shared cache advances September to rev 6 provisional while indicator is unmounted!
      sharedCache2604.observeAuthoritativeV3Revision('2026-09', 6, false);
      const secondMount2604 = render(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(secondMount2604.container.textContent).toContain('70%'));
      expect(secondMount2604.container.textContent).not.toContain('90%');
      secondMount2604.unmount();

      // R27-01 (indicator side) + R27-02 (all 4 invalidation scenarios) + R27-03 (sequential v2 A -> B) + R27-06 (contradictory metadata):
      // R27-01 & R27-02A/B: Load v2 official 90%, verify watermark populated, then invalidateFullEvidence:
      // live indicator MUST re-query and stop showing stale 90% Oficial, AND sessionStorage remount MUST NOT reuse it!
      generation += 'r2702ab';
      act(() => admitSyntheticSession('owner-r2702ab', generation));
      const sharedCache2702 = cudyrReportCache(
        loadCudyrReport,
        `owner-r2702ab:${generation}`,
        true
      );
      sharedCache2702.clear();
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrMonthProjection).mockReset();
      vi.mocked(readCudyrIndicatorSummary)
        .mockResolvedValueOnce({
          generatedAt: '2026-09-30T20:00:00Z',
          months: {
            ...baseOtherMonths2604,
            '2026-09': {
              state: 'ready',
              revision: 0,
              eligible: 10,
              categorized: 9,
              through: '2026-09-30',
              quality: 'Oficial',
              officialVersion: 'v2-A-2702',
              pendingDays: 0,
              reviewDays: 0,
            },
          },
        })
        .mockResolvedValueOnce({
          generatedAt: '2026-09-30T20:05:00Z',
          months: {
            ...baseOtherMonths2604,
            '2026-09': {
              state: 'ready',
              revision: 2,
              eligible: 10,
              categorized: 6,
              through: '2026-09-30',
              quality: 'Provisional',
              pendingDays: 1,
              reviewDays: 0,
            },
          },
        });
      const view2702 = render(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(view2702.container.textContent).toContain('90%'));
      expect(sharedCache2702.getMonthWatermark('2026-09')).toMatchObject({
        policyVersion: 2,
        hasOfficial: true,
        officialVersion: 'v2-A-2702',
      });
      // Invalidate full evidence -> live indicator MUST re-query and replace 90% with 60%!
      act(() => {
        sharedCache2702.invalidateFullEvidence('2026-09');
      });
      await waitFor(() => expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(view2702.container.textContent).toContain('60%'));
      view2702.unmount();

      // R27-02B: Remount from sessionStorage after invalidation (v2 official invalidated while unmounted):
      generation += 'r2702b';
      act(() => admitSyntheticSession('owner-r2702b', generation));
      const sharedCache2702b = cudyrReportCache(
        loadCudyrReport,
        `owner-r2702b:${generation}`,
        true
      );
      sharedCache2702b.clear();
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrIndicatorSummary)
        .mockResolvedValueOnce({
          generatedAt: '2026-09-30T20:00:00Z',
          months: {
            ...baseOtherMonths2604,
            '2026-09': {
              state: 'ready',
              revision: 0,
              eligible: 10,
              categorized: 9,
              through: '2026-09-30',
              quality: 'Oficial',
              officialVersion: 'v2-remount-2702b',
              pendingDays: 0,
              reviewDays: 0,
            },
          },
        })
        .mockResolvedValueOnce({
          generatedAt: '2026-09-30T20:05:00Z',
          months: {
            ...baseOtherMonths2604,
            '2026-09': {
              state: 'ready',
              revision: 3,
              eligible: 10,
              categorized: 7,
              through: '2026-09-30',
              quality: 'Provisional',
              pendingDays: 1,
              reviewDays: 0,
            },
          },
        });
      const first2702b = render(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(first2702b.container.textContent).toContain('90%'));
      first2702b.unmount();
      sharedCache2702b.invalidateIncompleteMonth('2026-09');
      const remount2702b = render(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(remount2702b.container.textContent).toContain('70%'));
      remount2702b.unmount();

      // R27-02C: Delayed Policy v2 official after `invalidateFullEvidence` MUST be rejected as stale!
      generation += 'r2702c';
      act(() => admitSyntheticSession('owner-r2702c', generation));
      const sharedCache2702c = cudyrReportCache(
        loadCudyrReport,
        `owner-r2702c:${generation}`,
        true
      );
      sharedCache2702c.clear();
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      let resolveDelayedV2!: (v: unknown) => void;
      vi.mocked(readCudyrIndicatorSummary)
        .mockImplementationOnce(
          () =>
            new Promise<unknown>(resolve => {
              resolveDelayedV2 = resolve;
            }) as ReturnType<typeof readCudyrIndicatorSummary>
        )
        .mockResolvedValueOnce({
          generatedAt: '2026-09-30T20:05:00Z',
          months: {
            ...baseOtherMonths2604,
            '2026-09': {
              state: 'ready',
              revision: 6,
              eligible: 10,
              categorized: 6,
              through: '2026-09-30',
              quality: 'Provisional',
              pendingDays: 1,
              reviewDays: 0,
            },
          },
        });
      const view2702c = render(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(resolveDelayedV2).toBeTypeOf('function'));
      act(() => {
        sharedCache2702c.invalidateFullEvidence('2026-09');
      });
      await act(async () => {
        resolveDelayedV2({
          generatedAt: '2026-09-30T20:00:00Z',
          months: {
            ...baseOtherMonths2604,
            '2026-09': {
              state: 'ready',
              revision: 0,
              eligible: 10,
              categorized: 9,
              through: '2026-09-30',
              quality: 'Oficial',
              officialVersion: 'v2-stale-2702c',
              pendingDays: 0,
              reviewDays: 0,
            },
          },
        });
      });
      await waitFor(() => expect(view2702c.container.textContent).toContain('60%'));
      expect(view2702c.container.textContent).not.toContain('90%');
      expect(sharedCache2702c.getMonthWatermark('2026-09')?.policyVersion).not.toBe(2);
      view2702c.unmount();

      // R27-02D: Cold-cache delayed Policy v3 official after `invalidateFullEvidence` MUST NEVER set
      // `hasOfficial: true` while `needsFullRevalidation` remains active!
      generation += 'r2702d';
      act(() => admitSyntheticSession('owner-r2702d', generation));
      const sharedCache2702d = cudyrReportCache(
        loadCudyrReport,
        `owner-r2702d:${generation}`,
        true
      );
      sharedCache2702d.clear();
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      let resolveDelayedV3!: (v: unknown) => void;
      vi.mocked(readCudyrIndicatorSummary)
        .mockImplementationOnce(
          () =>
            new Promise<unknown>(resolve => {
              resolveDelayedV3 = resolve;
            }) as ReturnType<typeof readCudyrIndicatorSummary>
        )
        .mockRejectedValueOnce(new Error('Offline retry'));
      const view2702d = render(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(resolveDelayedV3).toBeTypeOf('function'));
      act(() => {
        sharedCache2702d.invalidateFullEvidence('2026-09');
      });
      await act(async () => {
        resolveDelayedV3({
          generatedAt: '2026-09-30T20:00:00Z',
          months: {
            ...baseOtherMonths2604,
            '2026-09': {
              state: 'ready',
              revision: 5,
              eligible: 10,
              categorized: 9,
              through: '2026-09-30',
              quality: 'Oficial',
              officialVersion: 'off-v3-2702d',
              pendingDays: 0,
              reviewDays: 0,
            },
          },
        });
      });
      await waitFor(() => expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(2));
      // Mutation-proof: explicitly wait for the terminal error state of the retry (cannot pass while pending!).
      await waitFor(() =>
        expect(view2702d.container.textContent).toContain('No se pudo leer CUDYR')
      );
      expect(sharedCache2702d.needsFullRevalidation('2026-09')).toBe(true);
      // Mutation-proof (R30): delayed invalidated v3 reply MUST NOT create even a provisional watermark!
      expect(sharedCache2702d.getMonthWatermark('2026-09')).toBeUndefined();
      expect(view2702d.container.textContent).not.toContain('90%');
      view2702d.unmount();

      // R27-03: Sequential (non-concurrent) Policy v2 official version upgrade A -> B MUST succeed cleanly!
      generation += 'r2703';
      act(() => admitSyntheticSession('owner-r2703', generation));
      const sharedCache2703 = cudyrReportCache(loadCudyrReport, `owner-r2703:${generation}`, true);
      sharedCache2703.clear();
      sharedCache2703.put({
        schemaVersion: 1,
        policyVersion: 2,
        from: '2026-09-01',
        to: '2026-09-30',
        generatedAt: '2026-09-30T19:00:00Z',
        officialSnapshot: { version: 'v2-A-2703', savedAt: '2026-09-30T19:00:00Z' },
        rows: [],
        coverage: [],
        observations: [],
        captures: [],
        corrections: [],
        dischargeAudit: [],
        issues: [],
      });
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrIndicatorSummary).mockResolvedValueOnce({
        generatedAt: '2026-09-30T20:00:00Z',
        months: {
          ...baseOtherMonths2604,
          '2026-09': {
            state: 'ready',
            revision: 0,
            eligible: 10,
            categorized: 9,
            through: '2026-09-30',
            quality: 'Oficial',
            officialVersion: 'v2-B-2703',
            pendingDays: 0,
            reviewDays: 0,
          },
        },
      });
      const view2703 = render(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(view2703.container.textContent).toContain('90%'));
      expect(view2703.container.textContent).not.toContain('No se pudo leer CUDYR');
      expect(sharedCache2703.getMonthWatermark('2026-09')?.officialVersion).toBe('v2-B-2703');
      view2703.unmount();

      // R27-06 (live clinical slot!): Contradictory metadata (`policyVersion: 2, revision: 5`,
      // `policyVersion: 3, revision: 0`, and `Oficial` without `policyVersion`) with the LIVE
      // clinical slot MUST be rejected on restore and trigger a fresh Firebase query!
      const liveSlotNow = clinicalIndicatorSlot(new Date());
      for (const [label, badMeta] of [
        ['v2rev5', { policyVersion: 2, revision: 5 }],
        ['v3rev0', { policyVersion: 3, revision: 0 }],
        ['noPolicyOff', {}],
      ] as const) {
        generation += `r2706${label}`;
        act(() => admitSyntheticSession(`owner-r2706-${label}`, generation));
        sessionStorage.setItem(
          'hhr_cudyr_indicator_cache_v1',
          JSON.stringify({
            scope: `owner-r2706-${label}:${generation}`,
            entries: {
              '2026-08': {
                day: liveSlotNow,
                firstSyncAt: '',
                policyVersion: 3,
                revision: 1,
                summary: {
                  percentage: 100,
                  eligible: 10,
                  categorized: 10,
                  through: '2026-08-31',
                  quality: 'Provisional',
                },
              },
              '2026-09': {
                day: liveSlotNow,
                firstSyncAt: '',
                ...badMeta,
                summary: {
                  percentage: 100,
                  eligible: 10,
                  categorized: 10,
                  through: '2026-09-30',
                  quality: 'Oficial',
                },
              },
            },
          })
        );
        vi.mocked(readCudyrIndicatorSummary).mockReset();
        vi.mocked(readCudyrIndicatorSummary).mockResolvedValueOnce({
          generatedAt: '2026-09-30T20:00:00Z',
          months: {
            ...baseOtherMonths2604,
            '2026-09': {
              state: 'ready',
              revision: 3,
              eligible: 10,
              categorized: 7,
              through: '2026-09-30',
              quality: 'Provisional',
              pendingDays: 1,
              reviewDays: 0,
            },
          },
        });
        const view2706 = render(<CudyrMonthlyIndicator date="2026-09-30" />);
        await waitFor(() => expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(view2706.container.textContent).toContain('70%'));
        view2706.unmount();
      }

      // R28-02: `missingPrior` materialization returning a Policy v2 official closure MUST validate
      // & propagate the v2 watermark IMMEDIATELY — even if the second aggregate summary fails!
      generation += 'r2802';
      act(() => admitSyntheticSession('owner-r2802', generation));
      const sharedCache2802 = cudyrReportCache(loadCudyrReport, `owner-r2802:${generation}`, true);
      sharedCache2802.clear();
      const v2Doc2802 = {
        schemaVersion: 1,
        from: '2026-09-01',
        to: '2026-09-30',
        generatedAt: '2026-10-10T10:00:00Z',
        rows: [],
        coverage: Array.from({ length: 30 }, (_, i) => ({
          date: `2026-09-${String(i + 1).padStart(2, '0')}`,
          state: 'disponible' as const,
          lastSyncedAt: '',
          runId: '',
          reconstructionApproval: {
            approvedAt: '2026-10-10T10:00:00Z',
            approvedBy: 'Admin',
            reason: 'Oficial R28-02',
          },
        })),
        observations: [],
        captures: [],
        corrections: [],
        dischargeAudit: [],
        issues: [],
      };
      const v2Packed2802 = gzipSync(Buffer.from(JSON.stringify(v2Doc2802), 'utf8')).toString(
        'base64'
      );
      const v2Ver2802 = createHash('sha256')
        .update(JSON.stringify(['sv-r2802', v2Doc2802]))
        .digest('hex');
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrMonthProjection).mockReset();
      vi.mocked(readCudyrIndicatorSummary)
        .mockResolvedValueOnce({
          generatedAt: '2026-10-10T20:00:00Z',
          months: {
            ...baseOtherMonths2604,
            '2026-09': {
              state: 'missing',
              revision: 0,
              eligible: 0,
              categorized: 0,
              through: null,
              quality: 'Provisional',
              pendingDays: 0,
              reviewDays: 0,
            },
            '2026-10': {
              state: 'ready',
              revision: 1,
              eligible: 10,
              categorized: 8,
              through: '2026-10-09',
              quality: 'Provisional',
              pendingDays: 1,
              reviewDays: 0,
            },
          },
        })
        .mockRejectedValueOnce(new Error('Second aggregate transport failure'));
      vi.mocked(readCudyrMonthProjection).mockResolvedValueOnce({
        policyVersion: 2,
        official: {
          state: 'ready',
          sourceVersion: 'sv-r2802',
          version: v2Ver2802,
          savedAt: '2026-10-10T10:00:00Z',
          report: v2Packed2802,
        },
      });
      const view2802 = render(<CudyrMonthlyIndicator date="2026-10-10" />);
      await waitFor(() => expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(2));
      expect(sharedCache2802.getMonthWatermark('2026-09')).toMatchObject({
        policyVersion: 2,
        hasOfficial: true,
        officialVersion: v2Ver2802,
      });
      view2802.unmount();

      // R28-03: Even when an unrelated prior month (August) is `partial` (`allFresh === false`),
      // an external invalidation / new closure on September MUST trigger a fresh indicator read!
      generation += 'r2803';
      act(() => admitSyntheticSession('owner-r2803', generation));
      const sharedCache2803 = cudyrReportCache(loadCudyrReport, `owner-r2803:${generation}`, true);
      sharedCache2803.clear();
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      const partialAug2803 = {
        state: 'partial' as const,
        revision: 1,
        eligible: 0,
        categorized: 0,
        through: null,
        quality: 'Provisional' as const,
        pendingDays: 1,
        reviewDays: 0,
      };
      vi.mocked(readCudyrIndicatorSummary)
        .mockResolvedValueOnce({
          generatedAt: '2026-09-30T20:00:00Z',
          months: {
            ...baseOtherMonths2604,
            '2026-08': partialAug2803,
            '2026-09': {
              state: 'ready',
              revision: 5,
              eligible: 10,
              categorized: 9,
              through: '2026-09-30',
              quality: 'Oficial',
              officialVersion: 'off-v3-2803',
              pendingDays: 0,
              reviewDays: 0,
            },
          },
        })
        .mockResolvedValueOnce({
          generatedAt: '2026-09-30T20:05:00Z',
          months: {
            ...baseOtherMonths2604,
            '2026-08': partialAug2803,
            '2026-09': {
              state: 'ready',
              revision: 6,
              eligible: 10,
              categorized: 7,
              through: '2026-09-30',
              quality: 'Provisional',
              pendingDays: 1,
              reviewDays: 0,
            },
          },
        });
      const view2803 = render(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(view2803.container.textContent).toContain('90%'));
      act(() => {
        sharedCache2803.observeAuthoritativeV3Revision('2026-09', 6, false);
      });
      await waitFor(() => expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(view2803.container.textContent).toContain('70%'));
      view2803.unmount();

      // R28-04: Fresh Policy v3 `Oficial` response started AFTER `invalidateFullEvidence` while
      // `needsFullRevalidation` is still active MUST be clamped cleanly to `Provisional` (70%), NOT discarded!
      generation += 'r2804';
      act(() => admitSyntheticSession('owner-r2804', generation));
      const sharedCache2804 = cudyrReportCache(loadCudyrReport, `owner-r2804:${generation}`, true);
      sharedCache2804.clear();
      sharedCache2804.invalidateFullEvidence('2026-09');
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrIndicatorSummary).mockResolvedValueOnce({
        generatedAt: '2026-09-30T20:05:00Z',
        months: {
          ...baseOtherMonths2604,
          '2026-09': {
            state: 'ready',
            revision: 5,
            eligible: 10,
            categorized: 7,
            through: '2026-09-30',
            quality: 'Oficial',
            officialVersion: 'off-v3-2804',
            pendingDays: 0,
            reviewDays: 0,
          },
        },
      });
      const view2804 = render(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(view2804.container.textContent).toContain('70%'));
      expect(view2804.container.textContent).not.toContain('Oficial');
      const saved2804 = JSON.parse(sessionStorage.getItem('hhr_cudyr_indicator_cache_v1') || '{}');
      expect(saved2804?.entries?.['2026-09']?.summary?.quality).toBe('Provisional');
      expect(sharedCache2804.getMonthWatermark('2026-09')?.hasOfficial).toBe(false);
      view2804.unmount();

      // R28-05: Global `seq` MUST persist monotonically across `sessionStorage` restore even after
      // `requireVerification()` bumped `seq` without writing a report or invalidation map entry!
      generation += 'r2805';
      act(() => admitSyntheticSession('owner-r2805', generation));
      const sharedCache2805a = cudyrReportCache(loadCudyrReport, `owner-r2805:${generation}`, true);
      sharedCache2805a.clear();
      sharedCache2805a.observeAuthoritativeV2Official('2026-09', 'v2-2805');
      sharedCache2805a.requireVerification();
      sharedCache2805a.requireVerification();
      const seqBeforeRestore2805 = sharedCache2805a.currentSeq();
      // Fresh cache handle with a new owner restores from sessionStorage for the same session scope:
      const restoredHandle2805 = cudyrReportCache({}, `owner-r2805:${generation}`, true);
      expect(restoredHandle2805.currentSeq()).toBeGreaterThanOrEqual(seqBeforeRestore2805);

      // R28-06 (mutation-proof!): Explicit `evictPolicyV2` during an in-flight indicator read MUST
      // reject a delayed Policy v3 official reply even when no retry rev 6 masks it (retry fails with
      // terminal error, and delayed v3 rev 5 `onResponse` MUST NOT restore `hasOfficial: true`)!
      generation += 'r2806';
      act(() => admitSyntheticSession('owner-r2806', generation));
      const sharedCache2806 = cudyrReportCache(loadCudyrReport, `owner-r2806:${generation}`, true);
      sharedCache2806.clear();
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      let resolveDelayed2806!: (v: unknown) => void;
      let onRespDelayed2806: ((data: CudyrIndicatorSummaryReply) => void) | undefined;
      vi.mocked(readCudyrIndicatorSummary)
        .mockImplementationOnce((_month, _guard, opts) => {
          onRespDelayed2806 = opts?.onResponse;
          return new Promise<unknown>(resolve => {
            resolveDelayed2806 = resolve;
          }) as ReturnType<typeof readCudyrIndicatorSummary>;
        })
        .mockRejectedValueOnce(new Error('Evict retry offline'));
      const view2806 = render(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(resolveDelayed2806).toBeTypeOf('function'));
      act(() => {
        sharedCache2806.evictPolicyV2('2026-09');
      });
      await waitFor(() =>
        expect(view2806.container.textContent).toContain('No se pudo leer CUDYR')
      );
      const delayedRev5Payload2806 = {
        generatedAt: '2026-09-30T20:00:00Z',
        months: {
          ...baseOtherMonths2604,
          '2026-09': {
            state: 'ready' as const,
            revision: 5,
            eligible: 10,
            categorized: 9,
            through: '2026-09-30',
            quality: 'Oficial' as const,
            officialVersion: 'off-v3-2806',
            pendingDays: 0,
            reviewDays: 0,
          },
        },
      };
      await act(async () => {
        onRespDelayed2806?.(delayedRev5Payload2806);
        resolveDelayed2806(delayedRev5Payload2806);
      });
      expect(sharedCache2806.getMonthWatermark('2026-09')?.hasOfficial).not.toBe(true);
      expect(view2806.container.textContent).not.toContain('90%');
      view2806.unmount();

      // R28-07: Missing or empty `officialVersion` in restored indicator cache MUST NOT match a
      // known `wm.officialVersion` (both v2 and v3) -> MUST trigger a fresh Firebase query!
      for (const [tag, entryMeta, setupWm] of [
        [
          'v2',
          { policyVersion: 2, revision: 0 },
          (c: ReturnType<typeof cudyrReportCache>) =>
            c.observeAuthoritativeV2Official('2026-09', 'v2-known-B'),
        ],
        [
          'v3',
          { policyVersion: 3, revision: 5 },
          (c: ReturnType<typeof cudyrReportCache>) =>
            c.observeAuthoritativeV3Revision('2026-09', 5, true, undefined, 'v3-known-B'),
        ],
      ] as const) {
        generation += `r2807${tag}`;
        act(() => admitSyntheticSession(`owner-r2807-${tag}`, generation));
        const sc = cudyrReportCache(loadCudyrReport, `owner-r2807-${tag}:${generation}`, true);
        sc.clear();
        setupWm(sc);
        sessionStorage.setItem(
          'hhr_cudyr_indicator_cache_v1',
          JSON.stringify({
            scope: `owner-r2807-${tag}:${generation}`,
            entries: {
              '2026-08': {
                day: liveSlotNow,
                firstSyncAt: '',
                policyVersion: 3,
                revision: 1,
                cacheSeq: sc.currentSeq(),
                summary: {
                  percentage: 100,
                  eligible: 10,
                  categorized: 10,
                  through: '2026-08-31',
                  quality: 'Provisional',
                },
              },
              '2026-09': {
                day: liveSlotNow,
                firstSyncAt: '',
                ...entryMeta,
                cacheSeq: sc.currentSeq(),
                summary: {
                  percentage: 90,
                  eligible: 10,
                  categorized: 9,
                  through: '2026-09-30',
                  quality: 'Oficial',
                },
              },
            },
          })
        );
        vi.mocked(readCudyrIndicatorSummary).mockReset();
        vi.mocked(readCudyrIndicatorSummary).mockResolvedValueOnce({
          generatedAt: '2026-09-30T20:05:00Z',
          months: {
            ...baseOtherMonths2604,
            '2026-09': {
              state: 'ready',
              revision: entryMeta.revision,
              eligible: 10,
              categorized: 7,
              through: '2026-09-30',
              quality: 'Oficial',
              officialVersion: tag === 'v2' ? 'v2-known-B' : 'v3-known-B',
              pendingDays: 0,
              reviewDays: 0,
            },
          },
        });
        const view2807 = render(<CudyrMonthlyIndicator date="2026-09-30" />);
        await waitFor(() => expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(view2807.container.textContent).toContain('70%'));
        view2807.unmount();
      }

      // R29-01: When Sep ALREADY has a Policy v3 rev 5 official watermark, Oct indicator returns
      // Sep `missing` (causing the indicator itself to set `needsFullRevalidation('2026-09')`),
      // and `missingPrior` materialization returns a valid full Policy v2 official for Sep, `put()`
      // MUST clear `needsFullRevalidation`, switch watermark to v2 `hasOfficial: true`, and keep the
      // second aggregate summary `Oficial` (NOT clamped to Provisional)!
      generation += 'r2901';
      act(() => admitSyntheticSession('owner-r2901', generation));
      const sharedCache2901 = cudyrReportCache(loadCudyrReport, `owner-r2901:${generation}`, true);
      sharedCache2901.clear();
      sharedCache2901.observeAuthoritativeV3Revision('2026-09', 5, true, undefined, 'off-v3-5');
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrMonthProjection).mockReset();
      vi.mocked(readCudyrIndicatorSummary)
        .mockResolvedValueOnce({
          generatedAt: '2026-10-10T20:00:00Z',
          months: {
            ...baseOtherMonths2604,
            '2026-09': {
              state: 'missing',
              revision: 0,
              eligible: 0,
              categorized: 0,
              through: null,
              quality: 'Provisional',
              pendingDays: 0,
              reviewDays: 0,
            },
            '2026-10': {
              state: 'ready',
              revision: 1,
              eligible: 10,
              categorized: 8,
              through: '2026-10-09',
              quality: 'Provisional',
              pendingDays: 1,
              reviewDays: 0,
            },
          },
        })
        .mockResolvedValueOnce({
          generatedAt: '2026-10-10T20:01:00Z',
          months: {
            ...baseOtherMonths2604,
            '2026-09': {
              state: 'ready',
              revision: 0,
              eligible: 10,
              categorized: 9,
              through: '2026-09-30',
              quality: 'Oficial',
              officialVersion: v2Ver2802,
              pendingDays: 0,
              reviewDays: 0,
            },
            '2026-10': {
              state: 'ready',
              revision: 1,
              eligible: 10,
              categorized: 8,
              through: '2026-10-09',
              quality: 'Provisional',
              pendingDays: 1,
              reviewDays: 0,
            },
          },
        });
      vi.mocked(readCudyrMonthProjection).mockResolvedValueOnce({
        policyVersion: 2,
        official: {
          state: 'ready',
          sourceVersion: 'sv-r2802',
          version: v2Ver2802,
          savedAt: '2026-10-10T10:00:00Z',
          report: v2Packed2802,
        },
      });
      const view2901 = render(<CudyrMonthlyIndicator date="2026-10-10" />);
      await waitFor(() => expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(sharedCache2901.needsFullRevalidation('2026-09')).toBe(false));
      expect(sharedCache2901.getMonthWatermark('2026-09')).toMatchObject({
        policyVersion: 2,
        hasOfficial: true,
        officialVersion: v2Ver2802,
      });
      const saved2901 = JSON.parse(sessionStorage.getItem('hhr_cudyr_indicator_cache_v1') || '{}');
      expect(saved2901?.entries?.['2026-09']?.summary?.quality).toBe('Oficial');
      view2901.unmount();

      // R29-01 (mutation-proof wrong-month guard): Valid v2 payload for `2026-08` returned during
      // `missingPrior` materialization for `2026-09` MUST be rejected (no v2 watermark on `2026-09`
      // and `needsFullRevalidation('2026-09')` stays `true`)!
      generation += 'r2901wrong';
      act(() => admitSyntheticSession('owner-r2901wrong', generation));
      const sharedCache2901w = cudyrReportCache(
        loadCudyrReport,
        `owner-r2901wrong:${generation}`,
        true
      );
      sharedCache2901w.clear();
      sharedCache2901w.observeAuthoritativeV3Revision('2026-09', 5, true, undefined, 'off-v3-5');
      const v2AugDoc2901 = {
        ...v2Doc2802,
        from: '2026-08-01',
        to: '2026-08-31',
        coverage: Array.from({ length: 31 }, (_, i) => ({
          date: `2026-08-${String(i + 1).padStart(2, '0')}`,
          state: 'disponible' as const,
          lastSyncedAt: '',
          runId: '',
          reconstructionApproval: {
            approvedAt: '2026-10-10T10:00:00Z',
            approvedBy: 'Admin',
            reason: 'Wrong month',
          },
        })),
      };
      const v2AugPacked = gzipSync(Buffer.from(JSON.stringify(v2AugDoc2901), 'utf8')).toString(
        'base64'
      );
      const v2AugVer = createHash('sha256')
        .update(JSON.stringify(['sv-aug-wrong', v2AugDoc2901]))
        .digest('hex');
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrMonthProjection).mockReset();
      vi.mocked(readCudyrIndicatorSummary)
        .mockResolvedValueOnce({
          generatedAt: '2026-10-10T20:00:00Z',
          months: {
            ...baseOtherMonths2604,
            '2026-09': {
              state: 'missing',
              revision: 0,
              eligible: 0,
              categorized: 0,
              through: null,
              quality: 'Provisional',
              pendingDays: 0,
              reviewDays: 0,
            },
            '2026-10': {
              state: 'ready',
              revision: 1,
              eligible: 10,
              categorized: 8,
              through: '2026-10-09',
              quality: 'Provisional',
              pendingDays: 1,
              reviewDays: 0,
            },
          },
        })
        .mockRejectedValueOnce(new Error('Second summary fails'));
      vi.mocked(readCudyrMonthProjection).mockResolvedValueOnce({
        policyVersion: 2,
        official: {
          state: 'ready',
          sourceVersion: 'sv-aug-wrong',
          version: v2AugVer,
          savedAt: '2026-10-10T10:00:00Z',
          report: v2AugPacked,
        },
      });
      const view2901w = render(<CudyrMonthlyIndicator date="2026-10-10" />);
      await waitFor(() => expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(2));
      expect(sharedCache2901w.needsFullRevalidation('2026-09')).toBe(true);
      expect(sharedCache2901w.getMonthWatermark('2026-09')?.policyVersion).not.toBe(2);
      expect(sharedCache2901w.getMonthWatermark('2026-08')?.policyVersion).not.toBe(2);
      expect(sharedCache2901w.getMonthWatermark('2026-08')?.hasOfficial).toBe(false);
      expect(sharedCache2901w.getFullMonth('2026-08')).toBeUndefined();
      view2901w.unmount();

      // R32-02: During `missingPrior` materialization, a v3 reply with an invalid official
      // timestamp (`2026-09-31T10:00:00.000Z`) MUST NOT establish `hasOfficial: true` and MUST
      // lock `needsFullRevalidation('2026-09') === true`!
      generation += 'r3202';
      act(() => admitSyntheticSession('owner-r3202', generation));
      const sharedCache3202 = cudyrReportCache(loadCudyrReport, `owner-r3202:${generation}`, true);
      sharedCache3202.clear();
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrMonthProjection).mockReset();
      vi.mocked(readCudyrIndicatorSummary)
        .mockResolvedValueOnce({
          generatedAt: '2026-10-10T10:00:00Z',
          months: {
            ...baseOtherMonths2604,
            '2026-09': {
              state: 'missing',
              revision: 0,
              eligible: 0,
              categorized: 0,
              through: null,
              quality: 'Provisional',
              pendingDays: 0,
              reviewDays: 0,
            },
            '2026-10': {
              state: 'ready',
              revision: 1,
              eligible: 10,
              categorized: 8,
              through: '2026-10-09',
              quality: 'Provisional',
              pendingDays: 1,
              reviewDays: 0,
            },
          },
        })
        .mockRejectedValueOnce(new Error('Second summary fails R32-02'));
      vi.mocked(readCudyrMonthProjection).mockResolvedValueOnce({
        policyVersion: 3,
        state: 'ready',
        month: '2026-09',
        revision: 5,
        generatedAt: '2026-10-10T10:00:00.000Z',
        days: {},
        changedDays: [],
        removedDates: [],
        monthIssues: [],
        readIncomplete: false,
        official: { version: 'off-v3-bad-ts', savedAt: '2026-09-31T10:00:00.000Z' },
      });
      const view3202 = render(<CudyrMonthlyIndicator date="2026-10-10" />);
      await waitFor(() => expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(2));
      expect(sharedCache3202.needsFullRevalidation('2026-09')).toBe(true);
      expect(sharedCache3202.getMonthWatermark('2026-09')?.hasOfficial).not.toBe(true);
      view3202.unmount();

      // R33-01: Policy v2 `missingPrior` with malformed raw metadata (invalid calendar date,
      // empty/absent `savedAt`, or whitespace `version`) MUST invalidate BEFORE decoding throws
      // so `needsFullRevalidation('2026-09')` stays locked and blocks subsequent official marks!
      for (const [tag, badVer, badTs] of [
        ['bad-date', v2Ver2802, '2026-09-31T10:00:00.000Z'],
        ['empty-ts', v2Ver2802, ''],
        ['absent-ts', v2Ver2802, undefined],
        ['blank-ver', '  ', '2026-09-30T10:00:00.000Z'],
      ] as Array<[string, string, string | undefined]>) {
        generation += `r3301${tag}`;
        act(() => admitSyntheticSession(`owner-r3301-${tag}`, generation));
        const cache3301 = cudyrReportCache(
          loadCudyrReport,
          `owner-r3301-${tag}:${generation}`,
          true
        );
        cache3301.clear();
        vi.mocked(readCudyrIndicatorSummary).mockReset();
        vi.mocked(readCudyrMonthProjection).mockReset();
        vi.mocked(readCudyrIndicatorSummary)
          .mockResolvedValueOnce({
            generatedAt: '2026-10-10T10:00:00Z',
            months: {
              ...baseOtherMonths2604,
              '2026-09': {
                state: 'missing',
                revision: 0,
                eligible: 0,
                categorized: 0,
                through: null,
                quality: 'Provisional',
                pendingDays: 0,
                reviewDays: 0,
              },
              '2026-10': {
                state: 'ready',
                revision: 1,
                eligible: 10,
                categorized: 8,
                through: '2026-10-09',
                quality: 'Provisional',
                pendingDays: 1,
                reviewDays: 0,
              },
            },
          })
          .mockRejectedValueOnce(new Error('Second summary fails R33-01'));
        vi.mocked(readCudyrMonthProjection).mockResolvedValueOnce({
          policyVersion: 2,
          official: {
            state: 'ready',
            sourceVersion: 'sv-r3301',
            version: badVer,
            savedAt: badTs as string,
            report: v2Packed2802,
          },
        });
        const view3301 = render(<CudyrMonthlyIndicator date="2026-10-10" />);
        await waitFor(() => expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(2));
        expect(cache3301.needsFullRevalidation('2026-09')).toBe(true);
        expect(cache3301.getMonthWatermark('2026-09')?.hasOfficial).not.toBe(true);
        act(() =>
          cache3301.observeAuthoritativeV2Official('2026-09', v2Ver2802, cache3301.currentSeq())
        );
        expect(cache3301.getMonthWatermark('2026-09')?.hasOfficial).not.toBe(true);
        view3301.unmount();
      }

      // R29-02 (mutation-proof with real «Mes anterior» navigation on the SAME mounted hook!):
      // Aborted October run whose delayed `onResponse` fires with September rev 6 (70% Provisional)
      // AFTER clicking «Mes anterior» to September (rev 5, 90% Oficial) MUST reconcile to 70% Provisional!
      generation += 'r2902';
      act(() => admitSyntheticSession('owner-r2902', generation));
      const sharedCache2902 = cudyrReportCache(loadCudyrReport, `owner-r2902:${generation}`, true);
      sharedCache2902.clear();
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      let octOnResp2902: ((data: CudyrIndicatorSummaryReply) => void) | undefined;
      let resolveOct2902!: (v: unknown) => void;
      vi.mocked(readCudyrIndicatorSummary)
        .mockImplementationOnce((_month, _guard, opts) => {
          octOnResp2902 = opts?.onResponse;
          return new Promise<unknown>(resolve => {
            resolveOct2902 = resolve;
          }) as ReturnType<typeof readCudyrIndicatorSummary>;
        })
        .mockResolvedValueOnce({
          generatedAt: '2026-09-30T20:00:00Z',
          months: {
            ...baseOtherMonths2604,
            '2026-09': {
              state: 'ready',
              revision: 5,
              eligible: 10,
              categorized: 9,
              through: '2026-09-30',
              quality: 'Oficial',
              officialVersion: 'off-v3-5',
              pendingDays: 0,
              reviewDays: 0,
            },
          },
        })
        .mockResolvedValueOnce({
          generatedAt: '2026-09-30T20:05:00Z',
          months: {
            ...baseOtherMonths2604,
            '2026-09': {
              state: 'ready',
              revision: 6,
              eligible: 10,
              categorized: 7,
              through: '2026-09-30',
              quality: 'Provisional',
              pendingDays: 1,
              reviewDays: 0,
            },
          },
        });
      const view2902 = render(<CudyrMonthlyIndicator date="2026-10-10" />);
      await waitFor(() => expect(resolveOct2902).toBeTypeOf('function'));
      // Real in-place navigation via «Mes anterior» (keeps the SAME hook instance & selfPropagatingRef!):
      fireEvent.click(view2902.getByRole('button', { name: 'Mes anterior' }));
      await waitFor(() => expect(view2902.container.textContent).toContain('90%'));
      // Delayed aborted October `onResponse` fires with September rev 6 (70% Provisional)!
      const delayedOctReply2902 = {
        generatedAt: '2026-10-10T20:05:00Z',
        months: {
          ...baseOtherMonths2604,
          '2026-09': {
            state: 'ready' as const,
            revision: 6,
            eligible: 10,
            categorized: 7,
            through: '2026-09-30',
            quality: 'Provisional' as const,
            pendingDays: 1,
            reviewDays: 0,
          },
          '2026-10': {
            state: 'ready' as const,
            revision: 1,
            eligible: 10,
            categorized: 8,
            through: '2026-10-09',
            quality: 'Provisional' as const,
            pendingDays: 1,
            reviewDays: 0,
          },
        },
      };
      await act(async () => {
        octOnResp2902?.(delayedOctReply2902);
        resolveOct2902(delayedOctReply2902);
      });
      await waitFor(() => expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(3));
      await waitFor(() => expect(view2902.container.textContent).toContain('70%'));
      expect(view2902.container.textContent).not.toContain('90%');
      view2902.unmount();

      // R29-04: Identical Policy v3 Provisional re-read via `cache.put()` bumps benign `v2EvictedSeq`
      // WITHOUT `explicitEvictionSeq` -> remounting indicator MUST reuse cached v3 Provisional (0 extra calls)!
      generation += 'r2904';
      act(() => admitSyntheticSession('owner-r2904', generation));
      const sharedCache2904 = cudyrReportCache(loadCudyrReport, `owner-r2904:${generation}`, true);
      sharedCache2904.clear();
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrIndicatorSummary).mockResolvedValueOnce({
        generatedAt: '2026-09-30T20:00:00Z',
        months: {
          ...baseOtherMonths2604,
          '2026-09': {
            state: 'ready',
            revision: 2,
            eligible: 10,
            categorized: 8,
            through: '2026-09-30',
            quality: 'Provisional',
            pendingDays: 1,
            reviewDays: 0,
          },
        },
      });
      const first2904 = render(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(first2904.container.textContent).toContain('80%'));
      first2904.unmount();
      // Control re-reads identical v3 rev 2 Provisional (bumps benign `v2EvictedSeq`, not `explicitEvictionSeq`):
      sharedCache2904.put({
        schemaVersion: 1,
        policyVersion: 3,
        monthRevision: 2,
        from: '2026-09-01',
        to: '2026-09-30',
        generatedAt: '2026-09-30T20:02:00Z',
        rows: [],
        coverage: [],
        observations: [],
        captures: [],
        corrections: [],
        dischargeAudit: [],
        issues: [],
      });
      const remount2904 = render(<CudyrMonthlyIndicator date="2026-09-30" />);
      await waitFor(() => expect(remount2904.container.textContent).toContain('80%'));
      expect(readCudyrIndicatorSummary).toHaveBeenCalledTimes(1);
      remount2904.unmount();

      // R29-05 & R30-03 (mutation-proof!): Test BOTH v2 and v3 against empty `''`, whitespace `'   '`,
      // and missing `officialVersion` across ALL 4 transitions (`v3 r5->r5`, `v3 r5->r6`, `v2->v3 r5`, `v3 r5->v2`)!
      generation += 'r2905';
      act(() => admitSyntheticSession('owner-r2905', generation));
      const sharedCache2905 = cudyrReportCache(loadCudyrReport, `owner-r2905:${generation}`, true);
      // 1) Known v2 mark rejects missing/empty/whitespace v2 AND versionless v3 official (v2 -> v3 r5):
      sharedCache2905.clear();
      sharedCache2905.observeAuthoritativeV2Official('2026-09', 'v2-known-2905');
      const seqV2Known = sharedCache2905.getMonthWatermark('2026-09')!.seq;
      sharedCache2905.observeAuthoritativeV2Official('2026-09', undefined);
      sharedCache2905.observeAuthoritativeV2Official('2026-09', '');
      sharedCache2905.observeAuthoritativeV2Official('2026-09', '   ');
      sharedCache2905.observeAuthoritativeV3Revision('2026-09', 5, true, undefined, undefined);
      sharedCache2905.observeAuthoritativeV3Revision('2026-09', 5, true, undefined, '   ');
      expect(sharedCache2905.getMonthWatermark('2026-09')).toMatchObject({
        seq: seqV2Known,
        policyVersion: 2,
        hasOfficial: true,
        officialVersion: 'v2-known-2905',
      });
      // 2) Known v3 rev 5 mark rejects versionless v3 r5, v3 r6, whitespace v3, AND versionless v2 (v3 -> v2),
      // while still allowing legitimate officiality withdrawal (`hasOfficial: false`)!
      sharedCache2905.clear();
      sharedCache2905.observeAuthoritativeV3Revision('2026-09', 5, true, undefined, 'v3-known-A');
      const seqV3Known = sharedCache2905.getMonthWatermark('2026-09')!.seq;
      sharedCache2905.observeAuthoritativeV3Revision('2026-09', 5, true, undefined, undefined);
      sharedCache2905.observeAuthoritativeV3Revision('2026-09', 6, true, undefined, undefined);
      sharedCache2905.observeAuthoritativeV3Revision('2026-09', 6, true, undefined, '   ');
      sharedCache2905.observeAuthoritativeV2Official('2026-09', undefined);
      sharedCache2905.observeAuthoritativeV2Official('2026-09', '   ');
      expect(sharedCache2905.getMonthWatermark('2026-09')).toMatchObject({
        seq: seqV3Known,
        policyVersion: 3,
        monthRevision: 5,
        hasOfficial: true,
        officialVersion: 'v3-known-A',
      });
      // Cold-cache indicator receiving `officialVersion: ''` OR `'   '` for BOTH v2 & v3 MUST reject it!
      for (const [rev, badVer] of [
        [0, ''],
        [0, '   '],
        [5, ''],
        [5, '   '],
      ] as const) {
        sharedCache2905.clear();
        vi.mocked(readCudyrIndicatorSummary).mockReset();
        vi.mocked(readCudyrIndicatorSummary).mockResolvedValueOnce({
          generatedAt: '2026-09-30T20:00:00Z',
          months: {
            ...baseOtherMonths2604,
            '2026-09': {
              state: 'ready',
              revision: rev,
              eligible: 10,
              categorized: 9,
              through: '2026-09-30',
              quality: 'Oficial',
              officialVersion: badVer,
              pendingDays: 0,
              reviewDays: 0,
            },
          },
        });
        const viewBadVer = render(<CudyrMonthlyIndicator date="2026-09-30" />);
        await waitFor(() =>
          expect(viewBadVer.container.textContent).toContain('No se pudo leer CUDYR')
        );
        expect(sharedCache2905.getMonthWatermark('2026-09')).toBeUndefined();
        viewBadVer.unmount();
      }

      // R30-01: Repeated equivalent `partial` invalidations on the SELECTED month (dual indicators
      // on partial Sep, AND single indicator navigating Oct -> partial Sep with staggered `onResponse`)
      // MUST converge cleanly without looping!
      generation += 'r3001dual';
      act(() => admitSyntheticSession('owner-r3001dual', generation));
      cudyrReportCache(loadCudyrReport, `owner-r3001dual:${generation}`, true).clear();
      const partialSep3001 = {
        state: 'partial' as const,
        revision: 1,
        eligible: 0,
        categorized: 0,
        through: null,
        quality: 'Provisional' as const,
        pendingDays: 1,
        reviewDays: 0,
      };
      const queue3001: Array<{
        resolve: (v: CudyrIndicatorSummaryReply) => void;
        onResp?: (v: CudyrIndicatorSummaryReply) => void;
      }> = [];
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrIndicatorSummary).mockImplementation((_m, _g, opts) => {
        return new Promise<CudyrIndicatorSummaryReply>(resolve => {
          queue3001.push({ resolve, onResp: opts?.onResponse });
        });
      });
      const dualPartialView = render(
        <>
          <CudyrMonthlyIndicator date="2026-09-30" />
          <CudyrMonthlyIndicator date="2026-09-30" />
        </>
      );
      await waitFor(() => expect(queue3001.length).toBeGreaterThanOrEqual(2));
      const partialSepReply: CudyrIndicatorSummaryReply = {
        generatedAt: '2026-09-30T20:00:00Z',
        months: { ...baseOtherMonths2604, '2026-09': partialSep3001 },
      };
      // Drain staggered responses sequentially — MUST settle in <= 4 total calls with 0 pending!
      let drained3001 = 0;
      while (queue3001.length > 0 && drained3001 < 10) {
        const next = queue3001.shift()!;
        drained3001 += 1;
        await act(async () => {
          next.onResp?.(partialSepReply);
          next.resolve(partialSepReply);
        });
      }
      expect(queue3001).toHaveLength(0);
      expect(vi.mocked(readCudyrIndicatorSummary).mock.calls.length).toBeLessThanOrEqual(4);
      dualPartialView.unmount();

      // R30-01 Part B: Single indicator navigating Oct -> partial Sep via «Mes anterior» with staggered replies:
      generation += 'r3001nav';
      act(() => admitSyntheticSession('owner-r3001nav', generation));
      cudyrReportCache(loadCudyrReport, `owner-r3001nav:${generation}`, true).clear();
      const navQueue3001: Array<{
        resolve: (v: CudyrIndicatorSummaryReply) => void;
        onResp?: (v: CudyrIndicatorSummaryReply) => void;
      }> = [];
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrIndicatorSummary).mockImplementation((_m, _g, opts) => {
        return new Promise<CudyrIndicatorSummaryReply>(resolve => {
          navQueue3001.push({ resolve, onResp: opts?.onResponse });
        });
      });
      const navPartialView = render(<CudyrMonthlyIndicator date="2026-10-10" />);
      await waitFor(() => expect(navQueue3001.length).toBe(1));
      fireEvent.click(navPartialView.getByRole('button', { name: 'Mes anterior' }));
      await waitFor(() => expect(navQueue3001.length).toBe(2));
      let navDrained = 0;
      while (navQueue3001.length > 0 && navDrained < 10) {
        const next = navQueue3001.shift()!;
        navDrained += 1;
        await act(async () => {
          next.onResp?.(partialSepReply);
          next.resolve(partialSepReply);
        });
      }
      expect(navQueue3001).toHaveLength(0);
      expect(vi.mocked(readCudyrIndicatorSummary).mock.calls.length).toBeLessThanOrEqual(4);
      navPartialView.unmount();

      // R31-01: Evidence-clamped August `Oficial` (with `officialVersion`) + selected September `partial`
      // across TWO mounted indicators MUST NOT loop `'superseded'`!
      generation += 'r3101';
      act(() => admitSyntheticSession('owner-r3101', generation));
      const cache3101 = cudyrReportCache(loadCudyrReport, `owner-r3101:${generation}`, true);
      cache3101.clear();
      cache3101.invalidateFullEvidence('2026-08');
      const queue3101: Array<{
        resolve: (v: CudyrIndicatorSummaryReply) => void;
        onResp?: (v: CudyrIndicatorSummaryReply) => void;
      }> = [];
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrIndicatorSummary).mockImplementation((_m, _g, opts) => {
        return new Promise<CudyrIndicatorSummaryReply>(resolve => {
          queue3101.push({ resolve, onResp: opts?.onResponse });
        });
      });
      const clampedDualReply: CudyrIndicatorSummaryReply = {
        generatedAt: '2026-09-30T20:00:00Z',
        months: {
          ...baseOtherMonths2604,
          '2026-08': {
            state: 'ready',
            revision: 1,
            eligible: 10,
            categorized: 9,
            through: '2026-08-31',
            quality: 'Oficial',
            officialVersion: 'off-aug-v1-clamped',
            pendingDays: 0,
            reviewDays: 0,
          },
          '2026-09': partialSep3001,
        },
      };
      const dualClamped3101 = render(
        <>
          <CudyrMonthlyIndicator date="2026-09-30" />
          <CudyrMonthlyIndicator date="2026-09-30" />
        </>
      );
      await waitFor(() => expect(queue3101.length).toBeGreaterThanOrEqual(2));
      let drained3101 = 0;
      while (queue3101.length > 0 && drained3101 < 10) {
        const next = queue3101.shift()!;
        drained3101 += 1;
        await act(async () => {
          next.onResp?.(clampedDualReply);
          next.resolve(clampedDualReply);
        });
      }
      expect(queue3101).toHaveLength(0);
      expect(vi.mocked(readCudyrIndicatorSummary).mock.calls.length).toBeLessThanOrEqual(4);
      dualClamped3101.unmount();

      // Dual-indicator stability: two simultaneously mounted indicators with August `partial` MUST
      // converge immediately (no ping-pong loop)!
      generation += 'r29dual';
      act(() => admitSyntheticSession('owner-r29dual', generation));
      cudyrReportCache(loadCudyrReport, `owner-r29dual:${generation}`, true).clear();
      vi.mocked(readCudyrIndicatorSummary).mockReset();
      vi.mocked(readCudyrIndicatorSummary).mockResolvedValue({
        generatedAt: '2026-09-30T20:00:00Z',
        months: {
          ...baseOtherMonths2604,
          '2026-08': partialAug2803,
          '2026-09': {
            state: 'ready',
            revision: 5,
            eligible: 10,
            categorized: 9,
            through: '2026-09-30',
            quality: 'Oficial',
            officialVersion: 'off-v3-dual',
            pendingDays: 0,
            reviewDays: 0,
          },
        },
      });
      const dualView = render(
        <>
          <CudyrMonthlyIndicator date="2026-09-30" />
          <CudyrMonthlyIndicator date="2026-09-30" />
        </>
      );
      await waitFor(() => expect(dualView.container.textContent).toContain('90%'));
      await new Promise(r => setTimeout(r, 30));
      expect(vi.mocked(readCudyrIndicatorSummary).mock.calls.length).toBeLessThanOrEqual(4);
      dualView.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});
