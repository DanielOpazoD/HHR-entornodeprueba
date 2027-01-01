// @vitest-environment jsdom
import * as pendingPolicy from '@/domain/cudyr/cudyrPending';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCudyrReport } from '@/features/cudyr/hooks/useCudyrReport';
import { cudyrReportCache, cudyrReportIsVerified } from '@/services/cudyr/cudyrReportCache';
import { buildCudyrReport } from '@/services/cudyr/cudyrReportModel';
import { reportInput } from '../../services/cudyr/reportFixtures';
import { admitSyntheticSession, clearSyntheticSession } from '@/tests/utils/syntheticSession';

vi.mock('@/services/cudyr/cudyrReportLoader', () => ({
  loadCudyrReport: vi.fn(),
}));

const dataset = (from: string, to: string, version = 'v1') => ({
  ...buildCudyrReport(reportInput({ from, to })),
  coverage: [
    { date: to, state: 'disponible' as const, lastSyncedAt: '', runId: '', recordVersion: version },
  ],
});

beforeEach(() => {
  admitSyntheticSession('owner-a', 'a');
});

afterEach(clearSyntheticSession);

describe('CUDYR navigation cache', () => {
  it('reuses an official month across live census revisions but still verifies on refresh and expiry', async () => {
    const loader = vi.fn().mockImplementation(async (from, to) => ({
      ...dataset(from, to, 'approved-census'),
      officialSnapshot: { version: 'official-v1', savedAt: '2026-10-09T20:00:00Z' },
    }));
    const { result, rerender } = renderHook(
      ({ date, version }) => useCudyrReport(date, loader, { date, version }),
      { initialProps: { date: '2026-10-07', version: 'live-v1' } }
    );
    await waitFor(() => expect(result.current.busy).toBe(false));
    for (const [date, version] of [
      ['2026-10-06', 'live-v2'],
      ['2026-10-07', 'live-v3'],
      ['2026-10-07', 'live-v4'],
    ]) {
      rerender({ date, version });
      await waitFor(() => expect(result.current.data?.to).toBe(date));
      expect(result.current.busy).toBe(false);
    }
    expect(loader).toHaveBeenCalledTimes(1);
    expect(result.current.data?.officialSnapshot?.version).toBe('official-v1');
    await act(async () => result.current.load('2026-10-01', '2026-10-07'));
    expect(loader).toHaveBeenCalledTimes(2);
    const clock = vi
      .spyOn(Date, 'now')
      .mockReturnValue(Date.parse(result.current.data!.loadedAt!) + 120_001);
    try {
      rerender({ date: '2026-10-07', version: 'live-v5' });
      await waitFor(() => expect(loader).toHaveBeenCalledTimes(3));
      await waitFor(() => expect(result.current.busy).toBe(false));
    } finally {
      clock.mockRestore();
    }
  });

  it('returns to a loaded day without another server read, while explicit refresh reloads', async () => {
    const loader = vi.fn().mockImplementation(async (from, to) => dataset(from, to));
    const { result, rerender } = renderHook(({ date }) => useCudyrReport(date, loader), {
      initialProps: { date: '2026-10-06' },
    });
    await waitFor(() => expect(result.current.data?.to).toBe('2026-10-06'));
    rerender({ date: '2026-10-07' });
    await waitFor(() => expect(result.current.data?.to).toBe('2026-10-07'));
    rerender({ date: '2026-10-06' });
    await waitFor(() => expect(result.current.data?.to).toBe('2026-10-06'));
    expect(loader).toHaveBeenCalledTimes(2);
    expect(result.current.busy).toBe(false);
    await act(async () => result.current.load('2026-10-01', '2026-10-06'));
    expect(loader).toHaveBeenCalledTimes(3);
  });

  it('invalidates the cached day when its live census revision changes', async () => {
    let version = 'v1';
    const loader = vi.fn().mockImplementation(async (from, to) => dataset(from, to, version));
    const { result, rerender } = renderHook(
      ({ version }) => useCudyrReport('2026-10-06', loader, { date: '2026-10-06', version }),
      { initialProps: { version } }
    );
    await waitFor(() => expect(result.current.data).not.toBeNull());
    version = 'v2';
    rerender({ version });
    await waitFor(() => expect(result.current.data?.coverage[0].recordVersion).toBe('v2'));
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('does not reuse incomplete reads or reports from a previous session', async () => {
    const loader = vi.fn().mockImplementation(async (from, to) => ({
      ...dataset(from, to),
      issues: ['Lectura incompleta'],
    }));
    const { result, rerender } = renderHook(({ date }) => useCudyrReport(date, loader), {
      initialProps: { date: '2026-10-06' },
    });
    await waitFor(() => expect(result.current.data).not.toBeNull());
    rerender({ date: '2026-10-07' });
    await waitFor(() => expect(result.current.data?.to).toBe('2026-10-07'));
    rerender({ date: '2026-10-06' });
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(3));
    admitSyntheticSession('owner-b', 'b');
    rerender({ date: '2026-10-06' });
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(4));
  });

  it('invalidates for census deletion and recreation even without timestamps', async () => {
    let version = 'present:::';
    const loader = vi.fn().mockImplementation(async (from, to) => dataset(from, to, version));
    const { result, rerender } = renderHook(
      ({ version }) => useCudyrReport('2026-10-06', loader, { date: '2026-10-06', version }),
      { initialProps: { version } }
    );
    await waitFor(() => expect(result.current.data).not.toBeNull());
    for (version of ['missing', 'present:::']) {
      rerender({ version });
      await waitFor(() => expect(result.current.data?.coverage[0].recordVersion).toBe(version));
    }
    expect(loader).toHaveBeenCalledTimes(3);
  });

  it('shows the previous report immediately on reopening while Firebase verifies in the background', async () => {
    let finish!: (value: ReturnType<typeof dataset>) => void;
    const loader = vi
      .fn()
      .mockImplementationOnce(async (from, to) => dataset(from, to))
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            finish = resolve;
          })
      );
    const first = renderHook(() => useCudyrReport('2026-10-06', loader));
    await waitFor(() => expect(first.result.current.data).not.toBeNull());
    first.unmount();
    const second = renderHook(() => useCudyrReport('2026-10-06', loader));
    expect(second.result.current.data?.to).toBe('2026-10-06');
    expect(second.result.current.busy).toBe(true);
    await act(async () => finish(dataset('2026-10-01', '2026-10-06', 'new')));
    expect(second.result.current.data?.coverage[0].recordVersion).toBe('new');
  });

  it('projects an earlier day from a loaded monthly range without rereading Firebase', async () => {
    const loader = vi.fn().mockImplementation(async (from, to) => dataset(from, to));
    const { result, rerender } = renderHook(({ date }) => useCudyrReport(date, loader), {
      initialProps: { date: '2026-10-07' },
    });
    await waitFor(() => expect(result.current.data).not.toBeNull());
    rerender({ date: '2026-10-02' });
    await waitFor(() => expect(result.current.data?.to).toBe('2026-10-02'));
    expect(loader).toHaveBeenCalledTimes(1);
    expect(result.current.data?.rows.every(row => row.date <= '2026-10-02')).toBe(true);
  });

  it('retains the visible cached report if Firebase is unavailable on reopening', async () => {
    const loader = vi
      .fn()
      .mockImplementationOnce(async (from, to) => dataset(from, to))
      .mockRejectedValueOnce(new Error('Sin conexión'));
    const first = renderHook(() => useCudyrReport('2026-10-06', loader));
    await waitFor(() => expect(first.result.current.data).not.toBeNull());
    first.unmount();
    const second = renderHook(() => useCudyrReport('2026-10-06', loader));
    await waitFor(() => expect(second.result.current.error).toBe('Sin conexión'));
    expect(second.result.current.data?.to).toBe('2026-10-06');
    expect(
      cudyrReportIsVerified(
        second.result.current.data,
        second.result.current.busy,
        second.result.current.error
      )
    ).toBe(false);
  });

  it('stops checking deadlines after navigating to an already closed month', async () => {
    vi.useFakeTimers();
    const status = vi.spyOn(pendingPolicy, 'cudyrApplicationClosesAt');
    try {
      vi.setSystemTime(new Date('2026-10-03T11:59:30-05:00'));
      const loader = vi.fn(async (from: string, to: string) => ({
        ...dataset(from, to),
        generatedAt: new Date().toISOString(),
        coverage: Array.from({ length: Number(to.slice(-2)) }, (_, index) => ({
          date: from.slice(0, 8) + String(index + 1).padStart(2, '0'),
          state: 'disponible' as const,
          lastSyncedAt: '',
          runId: '',
        })),
      }));
      const view = renderHook(({ date }) => useCudyrReport(date, loader, undefined, true), {
        initialProps: { date: '2026-10-03' },
      });
      await act(async () => {});
      view.rerender({ date: '2026-09-30' });
      await act(async () => {});
      expect(view.result.current.data?.coverage).toHaveLength(30);
      status.mockClear();
      await act(async () => vi.advanceTimersByTime(60_000));
      expect(status).not.toHaveBeenCalled();
      expect(loader).toHaveBeenCalledTimes(2);
      view.unmount();
    } finally {
      status.mockRestore();
      vi.useRealTimers();
    }
  });

  it.each([
    [true, '2026-10-02', false],
    [false, '2026-10-02', false],
    [true, '2026-10-03', false],
    [true, '2026-10-03', true],
  ] as const)(
    'rereads Firebase on covered deadline with refresh=%s, date=%s, suspended=%s',
    async (refreshWindow, selectedDate, suspended) => {
      vi.useFakeTimers();
      let visibility: DocumentVisibilityState = 'visible';
      const visible = vi
        .spyOn(document, 'visibilityState', 'get')
        .mockImplementation(() => visibility);
      try {
        vi.setSystemTime(new Date('2026-10-03T11:59:59-05:00'));
        const loader = vi.fn().mockImplementation(async (from, to) => ({
          ...dataset(from, to),
          generatedAt: new Date().toISOString(),
          coverage: ['2026-10-02', to].map(date => ({
            date,
            state: 'disponible' as const,
            lastSyncedAt: '',
            runId: '',
          })),
          rows: buildCudyrReport(reportInput()).rows.map(row => ({
            ...row,
            date: '2026-10-02',
            applicationPending:
              new Date().getTime() < new Date('2026-10-03T12:00:00-05:00').getTime(),
          })),
        }));
        const { result, unmount } = renderHook(() =>
          useCudyrReport(selectedDate, loader, undefined, refreshWindow)
        );
        await act(async () => {});
        expect(result.current.data?.rows[0].applicationPending).toBe(true);
        if (suspended) {
          visibility = 'hidden';
          document.dispatchEvent(new Event('visibilitychange'));
          vi.setSystemTime(new Date('2026-10-03T12:04:00-05:00'));
          await act(async () => vi.advanceTimersByTime(2000));
          expect(loader).toHaveBeenCalledTimes(1);
          visibility = 'visible';
          await act(async () => {
            document.dispatchEvent(new Event('visibilitychange'));
            window.dispatchEvent(new Event('focus'));
          });
          await act(async () => vi.advanceTimersByTime(2000));
        } else {
          await act(async () => vi.advanceTimersByTime(1000));
        }
        expect(result.current.data?.rows[0].applicationPending).toBe(!refreshWindow);
        expect(loader).toHaveBeenCalledTimes(refreshWindow ? 2 : 1);
        unmount();
      } finally {
        visible.mockRestore();
        vi.useRealTimers();
      }
    }
  );

  it('re-verifies a cached prefix after a failed background read, even inside the freshness interval', async () => {
    const loader = vi.fn().mockImplementationOnce(async (from, to) => dataset(from, to));
    const first = renderHook(() => useCudyrReport('2026-10-07', loader));
    await waitFor(() => expect(first.result.current.data).not.toBeNull());
    first.unmount();
    loader.mockRejectedValueOnce(new Error('Sin conexión'));
    const second = renderHook(({ date }) => useCudyrReport(date, loader), {
      initialProps: { date: '2026-10-07' },
    });
    await waitFor(() => expect(second.result.current.error).toBe('Sin conexión'));
    let finish!: (value: ReturnType<typeof dataset>) => void;
    loader.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    second.rerender({ date: '2026-10-02' });
    expect(second.result.current.data?.to).toBe('2026-10-02');
    expect(second.result.current.busy).toBe(true);
    expect(loader).toHaveBeenCalledTimes(3);
    await act(async () => finish(dataset('2026-10-01', '2026-10-02')));
    expect(second.result.current.busy).toBe(false);
  });

  it('retains all cached rows and blocks verification on a resolved partial Firebase read', async () => {
    const loader = vi.fn().mockImplementationOnce(async (from, to) => dataset(from, to));
    const view = renderHook(() => useCudyrReport('2026-10-07', loader));
    await waitFor(() => expect(view.result.current.data).not.toBeNull());
    const original = view.result.current.data!.rows;
    loader.mockResolvedValueOnce({
      ...dataset('2026-10-01', '2026-10-07'),
      rows: [],
      issues: ['Lectura incompleta'],
    });
    await act(async () => view.result.current.load('2026-10-01', '2026-10-07'));
    expect(view.result.current.data?.rows).toEqual(original);
    expect(view.result.current.error).toContain('Se conserva la copia anterior');
    expect(
      cudyrReportIsVerified(
        view.result.current.data,
        view.result.current.busy,
        view.result.current.error
      )
    ).toBe(false);
  });

  it('locks export immediately and clears cached slices when invalidateMonth is broadcast', async () => {
    const loader = vi.fn().mockImplementation(async (from, to) => ({
      ...dataset(from, to),
      officialSnapshot: { version: 'official-v1', savedAt: '2026-10-09T20:00:00Z' },
    }));
    const view = renderHook(() => useCudyrReport('2026-10-07', loader));
    await waitFor(() => expect(view.result.current.busy).toBe(false));
    expect(
      cudyrReportIsVerified(
        view.result.current.data,
        view.result.current.busy,
        view.result.current.error
      )
    ).toBe(true);

    act(() => {
      cudyrReportCache(loader, 'owner-a:a', false).invalidateMonth('2026-10');
    });

    expect(view.result.current.data?.officialSnapshot).toBeUndefined();
    expect(view.result.current.data?.readIncomplete).toBe(true);
    expect(
      cudyrReportIsVerified(
        view.result.current.data,
        view.result.current.busy,
        view.result.current.error
      )
    ).toBe(false);
    expect(
      cudyrReportCache(loader, 'owner-a:a', false).get('2026-10-01', '2026-10-07')
    ).toBeUndefined();
  });
});
