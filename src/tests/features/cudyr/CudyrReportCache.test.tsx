// @vitest-environment jsdom
import * as pendingPolicy from '@/domain/cudyr/cudyrPending';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCudyrReport } from '@/features/cudyr/hooks/useCudyrReport';
import { buildCudyrReport } from '@/services/cudyr/cudyrReportModel';
import { reportInput } from '../../services/cudyr/reportFixtures';
import { admitSyntheticSession, clearSyntheticSession } from '@/tests/utils/syntheticSession';
vi.mock('@/services/cudyr/cudyrReportLoader', () => ({
  loadCudyrReport: vi.fn(),
  loadCudyrFullReport: vi.fn(),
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

it('does not invalidate or refetch a Policy v3 conforme day on dailyRecord revision updates', async () => {
  admitSyntheticSession('conforme-immutable-cache', 'a');
  const conformeDataset = {
    ...dataset('2026-10-01', '2026-10-12'),
    policyVersion: 3 as const,
    monthRevision: 4,
    dayStatuses: {
      '2026-10-12': {
        date: '2026-10-12',
        revision: 1,
        fingerprint: 'a'.repeat(64),
        state: 'conforme' as const,
        archiveState: 'complete' as const,
        censusAccepted: true,
        approvable: true,
        needsEloisa: false,
        eligible: 1,
        categorized: 1,
        review: 0,
        excluded: 0,
      },
    },
  };
  const loader = vi.fn().mockResolvedValue(conformeDataset);
  const { result, rerender } = renderHook(
    ({ version }) => useCudyrReport('2026-10-12', loader, { date: '2026-10-12', version }),
    { initialProps: { version: 'v1' } }
  );
  await waitFor(() => expect(result.current.busy).toBe(false));
  expect(loader).toHaveBeenCalledTimes(1);

  rerender({ version: 'v2-after-census-refresh' });
  await act(async () => {});
  expect(loader).toHaveBeenCalledTimes(1);
});

it('keeps an in-flight month projection alive when navigating to an earlier day of the same month', async () => {
  admitSyntheticSession('same-month-dedup', 'a');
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
  const { result, rerender } = renderHook(({ date }) => useCudyrReport(date, loader), {
    initialProps: { date: '2026-10-12' },
  });
  await waitFor(() => expect(loader).toHaveBeenCalledTimes(1));

  rerender({ date: '2026-10-10' });
  expect(aborted).toBe(false);
  expect(loader).toHaveBeenCalledTimes(1);

  await act(async () => finish(dataset('2026-10-01', '2026-10-12')));
  await waitFor(() => expect(result.current.busy).toBe(false));
  expect(result.current.data?.to).toBe('2026-10-10');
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

it('fires only one deadline refresh without an abort loop when a pre-closure cached copy crosses noon while remote fetch is slow (P1-13)', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  try {
    admitSyntheticSession('noon-no-loop', 'a');
    // Cached copy generated BEFORE 2026-10-03 12:00 Rapa Nui (2026-10-03T17:00:00Z).
    vi.setSystemTime(new Date('2026-10-03T16:50:00Z'));
    let resolveSlow: ((value: ReturnType<typeof dataset>) => void) | undefined;
    let abortedCount = 0;
    const loader = vi
      .fn()
      .mockImplementationOnce(async (from: string, to: string) => ({
        ...dataset(from, to),
        generatedAt: '2026-10-03T16:50:00.000Z',
        coverage: [
          { date: '2026-10-02', state: 'disponible' as const, lastSyncedAt: '', runId: '' },
        ],
      }))
      .mockImplementation((_from: string, _to: string, signal?: AbortSignal) => {
        signal?.addEventListener('abort', () => {
          abortedCount += 1;
        });
        return new Promise(resolve => {
          resolveSlow = resolve;
        });
      });

    const first = renderHook(() => useCudyrReport('2026-10-02', loader, undefined, true));
    await act(async () => {});
    expect(loader).toHaveBeenCalledTimes(1);

    // Advance past 12:00 Rapa Nui closure while remote verification stays pending!
    vi.setSystemTime(new Date('2026-10-03T17:05:00Z'));
    await act(async () => {
      vi.advanceTimersByTime(15 * 60 * 1000);
    });
    // Must trigger ONLY 1 refresh and NEVER abort/restart in a loop!
    expect(loader).toHaveBeenCalledTimes(2);
    expect(abortedCount).toBe(0);

    await act(async () => {
      resolveSlow?.({
        ...dataset('2026-10-01', '2026-10-02'),
        generatedAt: '2026-10-03T17:05:01.000Z',
        coverage: [
          {
            date: '2026-10-02',
            state: 'disponible' as const,
            lastSyncedAt: '',
            runId: '',
            recordVersion: 'v1',
          },
        ],
      });
    });
    expect(loader).toHaveBeenCalledTimes(2);
    expect(abortedCount).toBe(0);
    first.unmount();
  } finally {
    vi.useRealTimers();
  }
});

it('validates the revision of the newly selected day on a 12 -> 10 transition during an in-flight read (P2-1)', async () => {
  admitSyntheticSession('race-12-to-10', 'a');
  let resolveFirst: ((value: ReturnType<typeof dataset>) => void) | undefined;
  const multiDay = (from: string, to: string, v10: string, v12: string) => ({
    ...buildCudyrReport(reportInput({ from, to })),
    coverage: [
      {
        date: '2026-10-10',
        state: 'disponible' as const,
        lastSyncedAt: '',
        runId: '',
        recordVersion: v10,
      },
      {
        date: '2026-10-12',
        state: 'disponible' as const,
        lastSyncedAt: '',
        runId: '',
        recordVersion: v12,
      },
    ].filter(d => d.date <= to),
  });
  const loader = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveFirst = resolve;
        })
    )
    .mockResolvedValueOnce(multiDay('2026-10-01', '2026-10-10', 'v10-new', 'v12-v1'));

  const { result, rerender } = renderHook(
    ({ date, version }) => useCudyrReport(date, loader, { date, version }),
    { initialProps: { date: '2026-10-12', version: 'v12-v1' } }
  );
  // While 01..12 is still in flight, navigate back to day 10 whose live revision changed to v10-new!
  rerender({ date: '2026-10-10', version: 'v10-new' });
  // Resolve the in-flight 01..12 load with stale v10-old for day 10.
  await act(async () => {
    resolveFirst?.(multiDay('2026-10-01', '2026-10-12', 'v10-old', 'v12-v1'));
  });
  await waitFor(() => expect(loader).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(result.current.busy).toBe(false));
  expect(result.current.data?.to).toBe('2026-10-10');
  expect(result.current.data?.coverage.find(d => d.date === '2026-10-10')?.recordVersion).toBe(
    'v10-new'
  );
});

it('handles 12 -> 10 -> 11 navigation during retry and flags a 3rd revision arriving during retry (P2-B)', async () => {
  admitSyntheticSession('race-12-10-11', 'a');
  let resolveFirst: ((value: ReturnType<typeof dataset>) => void) | undefined;
  let resolveRetry: ((value: ReturnType<typeof dataset>) => void) | undefined;
  const multiDay = (from: string, to: string, v10: string, v11: string, v12: string) => ({
    ...buildCudyrReport(reportInput({ from, to })),
    coverage: [
      {
        date: '2026-10-10',
        state: 'disponible' as const,
        lastSyncedAt: '',
        runId: '',
        recordVersion: v10,
      },
      {
        date: '2026-10-11',
        state: 'disponible' as const,
        lastSyncedAt: '',
        runId: '',
        recordVersion: v11,
      },
      {
        date: '2026-10-12',
        state: 'disponible' as const,
        lastSyncedAt: '',
        runId: '',
        recordVersion: v12,
      },
    ].filter(d => d.date <= to),
  });
  const loader = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveFirst = resolve;
        })
    )
    .mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveRetry = resolve;
        })
    )
    .mockResolvedValueOnce(multiDay('2026-10-01', '2026-10-11', 'v10-v2', 'v11-v1', 'v12-v1'));

  const { result, rerender } = renderHook(
    ({ date, version }) => useCudyrReport(date, loader, { date, version }),
    { initialProps: { date: '2026-10-12', version: 'v12-v1' } }
  );
  // Navigate 12 -> 10 with newer v10-v2; first read resolves with stale v10-v1 -> triggers retry for 01..10!
  rerender({ date: '2026-10-10', version: 'v10-v2' });
  await act(async () => {
    resolveFirst?.(multiDay('2026-10-01', '2026-10-12', 'v10-v1', 'v11-v1', 'v12-v1'));
  });
  await waitFor(() => expect(loader).toHaveBeenCalledTimes(2));

  // While the retry for 01..10 is in flight, navigate 10 -> 11! Must NOT stay stuck on 10!
  rerender({ date: '2026-10-11', version: 'v11-v1' });
  await waitFor(() => expect(loader).toHaveBeenCalledTimes(3));
  await waitFor(() => expect(result.current.busy).toBe(false));
  expect(result.current.data?.to).toBe('2026-10-11');
  resolveRetry?.(multiDay('2026-10-01', '2026-10-10', 'v10-v2', 'v11-v1', 'v12-v1'));

  // Now verify a 3rd revision arriving DURING retry flags stale instead of silently accepting v10-v2!
  admitSyntheticSession('race-retry-v3', 'b');
  let resolveA: ((value: ReturnType<typeof dataset>) => void) | undefined;
  let resolveB: ((value: ReturnType<typeof dataset>) => void) | undefined;
  const loader2 = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveA = resolve;
        })
    )
    .mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveB = resolve;
        })
    );
  const h2 = renderHook(({ date, version }) => useCudyrReport(date, loader2, { date, version }), {
    initialProps: { date: '2026-10-10', version: 'v1' },
  });
  h2.rerender({ date: '2026-10-10', version: 'v2' });
  await act(async () => {
    resolveA?.(dataset('2026-10-01', '2026-10-10', 'v1'));
  });
  await waitFor(() => expect(loader2).toHaveBeenCalledTimes(2));
  // v3 arrives while retry (expecting v2) is in flight; retry resolves with v2 -> MUST flag stale!
  h2.rerender({ date: '2026-10-10', version: 'v3' });
  await act(async () => {
    resolveB?.(dataset('2026-10-01', '2026-10-10', 'v2'));
  });
  await waitFor(() => expect(h2.result.current.busy).toBe(false));
  expect(h2.result.current.error).toContain('cambios pendientes');
});

it('retries on attempt 0 when a pre-existing live revision already mismatches before the read starts (extra P2-B)', async () => {
  admitSyntheticSession('preexisting-mismatch', 'a');
  const { cudyrReportIsVerified } = await import('@/services/cudyr/cudyrReportCache');
  const loader = vi
    .fn()
    .mockResolvedValueOnce(dataset('2026-10-01', '2026-10-15', 'v1'))
    .mockResolvedValueOnce(dataset('2026-10-01', '2026-10-15', 'v1'));

  const { result } = renderHook(() =>
    useCudyrReport('2026-10-15', loader, { date: '2026-10-15', version: 'v2' })
  );
  await waitFor(() => expect(loader).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(result.current.busy).toBe(false));
  expect(result.current.error).toContain('cambios pendientes');
  expect(
    cudyrReportIsVerified(result.current.data, result.current.busy, result.current.error)
  ).toBe(false);
});

it('never rolls back visible UI to an older Policy v3 monthRevision when a newer revision is already cached (R3-07)', async () => {
  admitSyntheticSession('hook-monotonic-v3', 'a');
  let resolveSlow!: (
    value: ReturnType<typeof dataset> & {
      policyVersion: 3;
      monthRevision: number;
      officialSnapshot?: { version: string; savedAt: string };
    }
  ) => void;
  const loader = vi.fn().mockImplementationOnce(
    () =>
      new Promise(resolve => {
        resolveSlow = resolve;
      })
  );

  const { result } = renderHook(() => useCudyrReport('2026-10-15', loader));
  await waitFor(() => expect(loader).toHaveBeenCalledTimes(1));

  // Another consumer writes newer rev 12 (official withdrawn) into the shared cache before rev 11 finishes!
  const { cudyrReportCache } = await import('@/services/cudyr/cudyrReportCache');
  const { authoringSessionScope } = await import('@/services/session/authoringSession');
  cudyrReportCache(loader, authoringSessionScope(), false).put({
    ...dataset('2026-10-01', '2026-10-15', 'v12'),
    policyVersion: 3,
    monthRevision: 12,
    officialSnapshot: undefined,
  });

  await act(async () => {
    resolveSlow({
      ...dataset('2026-10-01', '2026-10-15', 'v11'),
      policyVersion: 3,
      monthRevision: 11,
      officialSnapshot: { version: 'old-v11', savedAt: '2026-10-15T18:00:00Z' },
    });
  });
  await waitFor(() => expect(result.current.busy).toBe(false));
  expect(result.current.data?.monthRevision).toBe(12);
  expect(result.current.data?.officialSnapshot).toBeUndefined();
});
