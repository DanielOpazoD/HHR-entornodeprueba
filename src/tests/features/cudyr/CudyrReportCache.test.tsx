// @vitest-environment jsdom
import * as pendingPolicy from '@/domain/cudyr/cudyrPending';
import { loadCudyrReport } from '@/services/cudyr/cudyrReportLoader';
import { readCudyrReadView, saveCudyrReadView } from '@/features/cudyr/report/cudyrReadView';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCudyrReport } from '@/features/cudyr/hooks/useCudyrReport';
import { buildCudyrReport } from '@/services/cudyr/cudyrReportModel';
import { reportInput } from '../../services/cudyr/reportFixtures';
import { admitSyntheticSession, clearSyntheticSession } from '@/tests/utils/syntheticSession';
vi.mock('@/features/cudyr/report/cudyrReadView', () => ({
  readCudyrReadView: vi.fn(),
  saveCudyrReadView: vi.fn(),
}));
vi.mock('@/services/cudyr/cudyrReportLoader', () => ({ loadCudyrReport: vi.fn() }));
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
});

it('shows the previous report immediately on reopening while Firebase verifies in the background', async () => {
  let finish: (value: ReturnType<typeof dataset>) => void;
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
  await act(async () => finish!(dataset('2026-10-01', '2026-10-06', 'new')));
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
      if (!refreshWindow)
        expect(result.current.data?.generatedAt).toBe(
          new Date('2026-10-03T11:59:59-05:00').toISOString()
        );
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
  let finish: (value: ReturnType<typeof dataset>) => void;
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

it('retains the last good cache across a failed forced refresh and reopening', async () => {
  const loader = vi.fn().mockImplementationOnce(async (from, to) => dataset(from, to));
  const first = renderHook(() => useCudyrReport('2026-10-07', loader));
  await waitFor(() => expect(first.result.current.data).not.toBeNull());
  loader.mockRejectedValueOnce(new Error('Sin conexión'));
  await act(async () => first.result.current.load('2026-10-01', '2026-10-07'));
  expect(first.result.current.error).toBe('Sin conexión');
  first.unmount();
  loader.mockImplementationOnce(() => new Promise(() => {}));
  const second = renderHook(() => useCudyrReport('2026-10-07', loader));
  expect(second.result.current.data?.to).toBe('2026-10-07');
  expect(second.result.current.busy).toBe(true);
  expect(loader).toHaveBeenCalledTimes(3);
  second.unmount();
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
});

it('keeps cached official rows visible but busy until remote verification completes', async () => {
  const data = {
    ...dataset('2026-10-01', '2026-10-06'),
    officialSnapshot: { version: 'v1', savedAt: '2026-10-09T20:00:00Z' },
  };
  let finish: (value: typeof data) => void;
  const loader = vi
    .fn()
    .mockResolvedValueOnce(data)
    .mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
  const first = renderHook(() => useCudyrReport('2026-10-06', loader));
  await waitFor(() => expect(first.result.current.busy).toBe(false));
  first.unmount();
  const second = renderHook(() => useCudyrReport('2026-10-06', loader));
  expect(second.result.current.data?.officialSnapshot).toEqual(data.officialSnapshot);
  expect(second.result.current.busy).toBe(true);
  await act(async () => finish!(data));
  expect(second.result.current.busy).toBe(false);
});

it('re-reads an overlapping pre-sync snapshot even when it completed after the sync', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date('2026-10-10T19:00:00Z'));
    let finish: (value: ReturnType<typeof dataset>) => void;
    const loader = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            finish = resolve;
          })
      )
      .mockImplementation(async (from, to) => dataset(from, to, 'post-sync'));
    const before = renderHook(() => useCudyrReport('2026-10-09', loader));
    vi.setSystemTime(new Date('2026-10-10T20:01:00Z'));
    await act(async () => finish(dataset('2026-10-01', '2026-10-09', 'pre-sync')));
    expect(before.result.current.data?.loadedAt).toBe('2026-10-10T20:01:00.000Z');
    before.unmount();
    const card = renderHook(() =>
      useCudyrReport('2026-10-09', loader, undefined, false, {
        day: '2026-10-10',
        firstSyncAt: '2026-10-10T20:00:00Z',
      })
    );
    await act(async () => {});
    expect(loader).toHaveBeenCalledTimes(2);
    expect(card.result.current.data?.coverage[0].recordVersion).toBe('post-sync');
    card.unmount();
  } finally {
    vi.useRealTimers();
  }
});

it('does not infer sync ordering from equal timestamps, then reuses the explicitly post-sync read', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date('2026-10-10T20:00:00Z'));
    const loader = vi.fn().mockImplementation(async (from, to) => dataset(from, to));
    const before = renderHook(() => useCudyrReport('2026-10-09', loader));
    await act(async () => {});
    before.unmount();
    const useRead = () =>
      useCudyrReport('2026-10-09', loader, undefined, false, {
        day: '2026-10-10',
        firstSyncAt: '2026-10-10T20:00:00Z',
      });
    const card = renderHook(useRead);
    await act(async () => {});
    expect(loader).toHaveBeenCalledTimes(2);
    card.unmount();
    const reopened = renderHook(useRead);
    await act(async () => {});
    expect(loader).toHaveBeenCalledTimes(2);
    expect(reopened.result.current.busy).toBe(false);
    reopened.unmount();
  } finally {
    vi.useRealTimers();
  }
});

it('refreshes on the next clinical day when a cached read merely finished after midnight', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date('2026-10-11T04:59:59Z'));
    let finish: (value: ReturnType<typeof dataset>) => void;
    const loader = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            finish = resolve;
          })
      )
      .mockImplementation(async (from, to) => dataset(from, to, 'new-day'));
    const before = renderHook(() => useCudyrReport('2026-10-09', loader));
    vi.setSystemTime(new Date('2026-10-11T05:01:00Z'));
    await act(async () => finish(dataset('2026-10-01', '2026-10-09', 'previous-day')));
    before.unmount();
    const card = renderHook(() =>
      useCudyrReport('2026-10-09', loader, undefined, false, {
        day: '2026-10-11',
        firstSyncAt: '',
      })
    );
    await act(async () => {});
    expect(loader).toHaveBeenCalledTimes(2);
    expect(card.result.current.data?.coverage[0].recordVersion).toBe('new-day');
    card.unmount();
  } finally {
    vi.useRealTimers();
  }
});

it('displays a saved Firebase view while verifying and replaces it with fresh evidence', async () => {
  admitSyntheticSession('firebase-copy-owner', 'a');
  let finish!: (value: ReturnType<typeof dataset>) => void;
  const saved = { ...dataset('2026-10-01', '2026-10-12'), readViewSnapshot: 'saved' };
  vi.mocked(readCudyrReadView).mockResolvedValue(saved);
  vi.mocked(loadCudyrReport).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  const { result } = renderHook(() => useCudyrReport('2026-10-12'));
  await waitFor(() => expect(result.current.data?.readViewSnapshot).toBe('saved'));
  expect(result.current.busy).toBe(true);
  const fresh = { ...dataset('2026-10-01', '2026-10-12'), readIncomplete: false };
  await act(async () => finish(fresh));
  await waitFor(() => expect(result.current.busy).toBe(false));
  expect(result.current.data?.readViewSnapshot).toBeUndefined();
  expect(saveCudyrReadView).toHaveBeenCalledWith(
    expect.objectContaining({ readIncomplete: false })
  );
});

it('a late presentation copy cannot replace a completed authoritative read', async () => {
  admitSyntheticSession('firebase-late-copy-owner', 'a');
  let finish!: (value: ReturnType<typeof dataset> & { readViewSnapshot: string }) => void;
  vi.mocked(readCudyrReadView).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  vi.mocked(loadCudyrReport).mockResolvedValueOnce({
    ...dataset('2026-10-01', '2026-10-12'),
    readIncomplete: false,
  });
  const { result } = renderHook(() => useCudyrReport('2026-10-12'));
  await waitFor(() => expect(result.current.busy).toBe(false));
  const current = result.current.data;
  await act(async () =>
    finish({ ...dataset('2026-10-01', '2026-10-12'), readViewSnapshot: 'late' })
  );
  expect(result.current.data).toBe(current);
});

it.each(['incomplete', 'failed'])(
  'discards the provisional Firebase copy after a %s authoritative attempt',
  async failure => {
    admitSyntheticSession(`firebase-failure-${failure}`, 'a');
    const saved = { ...dataset('2026-10-01', '2026-10-12'), readViewSnapshot: 'saved' };
    vi.mocked(readCudyrReadView).mockResolvedValueOnce(saved);
    let finish!: () => void;
    vi.mocked(loadCudyrReport).mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          finish = () =>
            failure === 'failed'
              ? reject(new Error('Lectura fallida'))
              : resolve({
                  ...dataset('2026-10-01', '2026-10-12'),
                  readIncomplete: true,
                  issues: ['Lectura incompleta'],
                });
        })
    );
    const { result } = renderHook(() => useCudyrReport('2026-10-12'));
    await waitFor(() => expect(result.current.data?.readViewSnapshot).toBe('saved'));
    await act(async () => finish());
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(result.current.data?.readViewSnapshot).toBeUndefined();
    expect(result.current.error).toBeTruthy();
    if (failure === 'failed') expect(result.current.data).toBeNull();
  }
);

it('does not promote the display copy to last-good data when a census revision restarts verification', async () => {
  admitSyntheticSession('firebase-restarted-copy', 'a');
  const saved = { ...dataset('2026-10-01', '2026-10-12'), readViewSnapshot: 'saved' };
  vi.mocked(readCudyrReadView).mockResolvedValue(saved);
  let fail!: () => void;
  vi.mocked(loadCudyrReport)
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = () => reject(new Error('offline'));
        })
    );
  const { result, rerender } = renderHook(
    ({ version }) => useCudyrReport('2026-10-12', loadCudyrReport, { date: '2026-10-12', version }),
    { initialProps: { version: 'old' } }
  );
  await waitFor(() => expect(result.current.data?.readViewSnapshot).toBe('saved'));
  rerender({ version: 'new' });
  await waitFor(() => expect(fail).toBeDefined());
  await act(async () => fail());
  expect(result.current.data).toBeNull();
  expect(result.current.busy).toBe(false);
});

it('does not abort and restart an in-flight load when daily record bootstrap resolves the first revision', async () => {
  admitSyntheticSession('bootstrap-no-abort', 'a');
  let finish!: (value: ReturnType<typeof dataset>) => void;
  let aborted = false;
  const loader = vi.fn().mockImplementation(
    (_from: string, _to: string, signal?: AbortSignal) =>
      new Promise(resolve => {
        signal?.addEventListener('abort', () => {
          aborted = true;
        });
        finish = resolve;
      })
  );
  const { result, rerender } = renderHook(
    ({ date, version }) => useCudyrReport(date, loader, { date, version }),
    { initialProps: { date: '2026-10-15', version: '' } }
  );
  expect(loader).toHaveBeenCalledTimes(1);
  rerender({ date: '2026-10-15', version: 'present:2026-10-15T12:00:00Z::' });
  expect(aborted).toBe(false);
  expect(loader).toHaveBeenCalledTimes(1);
  await act(async () =>
    finish(dataset('2026-10-01', '2026-10-15', 'present:2026-10-15T12:00:00Z::'))
  );
  await waitFor(() => expect(result.current.busy).toBe(false));
  expect(result.current.data?.to).toBe('2026-10-15');
});

it('invalidates an older superset cache entry when a newer prefix is stored after recovery', async () => {
  admitSyntheticSession('prefix-invalidates-superset', 'a');
  const { cudyrReportCache } = await import('@/services/cudyr/cudyrReportCache');
  const owner = {};
  const store = cudyrReportCache(owner, 'prefix-invalidates-superset', false);
  store.put({
    ...dataset('2026-10-01', '2026-10-30', 'before'),
    loadedAt: '2026-10-30T10:00:00.000Z',
  });
  store.put({
    ...dataset('2026-10-01', '2026-10-29', 'recovered'),
    loadedAt: '2026-10-30T10:01:00.000Z',
  });
  expect(store.get('2026-10-01', '2026-10-30')?.cacheVerificationRequired).toBe(true);
  expect(store.get('2026-10-01', '2026-10-29')?.cacheVerificationRequired).toBe(false);
});

it('reloads when a newer live revision arrives during the first in-flight read and returns stale coverage', async () => {
  admitSyntheticSession('first-revision-race', 'a');
  let finishFirst!: (value: ReturnType<typeof dataset>) => void;
  const loader = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finishFirst = resolve;
        })
    )
    .mockResolvedValueOnce(dataset('2026-10-01', '2026-10-15', 'v2'));
  const { result, rerender } = renderHook(
    ({ date, version }) => useCudyrReport(date, loader, { date, version }),
    { initialProps: { date: '2026-10-15', version: '' } }
  );
  rerender({ date: '2026-10-15', version: 'v2' });
  expect(loader).toHaveBeenCalledTimes(1);
  await act(async () => finishFirst(dataset('2026-10-01', '2026-10-15', 'v1')));
  await waitFor(() => expect(loader).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(result.current.busy).toBe(false));
  expect(result.current.data?.coverage[0].recordVersion).toBe('v2');
  expect(result.current.error).toBe('');
});

it('leaves the report unverified when the bounded retry still returns a stale revision behind a pending local edit', async () => {
  admitSyntheticSession('first-revision-still-stale', 'a');
  const { cudyrReportIsVerified } = await import('@/services/cudyr/cudyrReportCache');
  let finishFirst!: (value: ReturnType<typeof dataset>) => void;
  const loader = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finishFirst = resolve;
        })
    )
    .mockResolvedValueOnce(dataset('2026-10-01', '2026-10-15', 'v1'));
  const { result, rerender } = renderHook(
    ({ date, version }) => useCudyrReport(date, loader, { date, version }),
    { initialProps: { date: '2026-10-15', version: '' } }
  );
  rerender({ date: '2026-10-15', version: 'v2' });
  await act(async () => finishFirst(dataset('2026-10-01', '2026-10-15', 'v1')));
  await waitFor(() => expect(loader).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(result.current.busy).toBe(false));
  expect(result.current.error).toContain('cambios pendientes');
  expect(
    cudyrReportIsVerified(result.current.data, result.current.busy, result.current.error)
  ).toBe(false);
});

it('restarts cleanly under React StrictMode double-effect invocation with a fresh cache', async () => {
  const { StrictMode, createElement } = await import('react');
  admitSyntheticSession('strict-mode-replay', 'a');
  const loader = vi.fn().mockImplementation(async (from: string, to: string) => dataset(from, to));
  const first = renderHook(() => useCudyrReport('2026-10-15', loader));
  await waitFor(() => expect(first.result.current.busy).toBe(false));
  first.unmount();

  const second = renderHook(() => useCudyrReport('2026-10-15', loader), {
    wrapper: ({ children }) => createElement(StrictMode, null, children),
  });
  await waitFor(() => expect(second.result.current.busy).toBe(false));
  expect(second.result.current.data?.to).toBe('2026-10-15');
  second.unmount();
});

it('forces indicator re-verification when an overlapping superset cache entry is invalidated', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date('2026-10-30T15:00:00Z'));
    admitSyntheticSession('indicator-invalidated-superset', 'a');
    const { cudyrReportCache } = await import('@/services/cudyr/cudyrReportCache');
    const { authoringSessionScope } = await import('@/services/session/authoringSession');
    const loader = vi
      .fn()
      .mockResolvedValueOnce(dataset('2026-10-01', '2026-10-30', 'before'))
      .mockResolvedValueOnce(dataset('2026-10-01', '2026-10-30', 'after'));
    const store = cudyrReportCache(loader, authoringSessionScope(), false);
    const first = renderHook(() =>
      useCudyrReport('2026-10-30', loader, undefined, false, {
        day: '2026-10-30',
        firstSyncAt: '',
      })
    );
    await act(async () => {});
    first.unmount();
    store.put({
      ...dataset('2026-10-01', '2026-10-29', 'recovered'),
      loadedAt: '2026-10-30T15:01:00.000Z',
    });
    const second = renderHook(() =>
      useCudyrReport('2026-10-30', loader, undefined, false, {
        day: '2026-10-30',
        firstSyncAt: '',
      })
    );
    await act(async () => {});
    expect(loader).toHaveBeenCalledTimes(2);
    expect(second.result.current.data?.coverage[0].recordVersion).toBe('after');
    second.unmount();
  } finally {
    vi.useRealTimers();
  }
});
