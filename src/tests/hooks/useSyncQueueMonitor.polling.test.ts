// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DAILY_RECORD_STORE_CHANGED_EVENT } from '@/services/storage/indexeddb/indexedDbRecordEvents';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { useSyncQueueAlertCounts } from '@/hooks/useSyncQueueAlertCounts';
import { useSyncQueueMonitor } from '@/features/rayen-import/hooks/useSyncQueueMonitor';
const mocks = vi.hoisted(() => ({ telemetry: vi.fn(), operations: vi.fn(), alerts: vi.fn() }));
vi.mock('@/services/storage/sync', () => ({
  getSyncQueueTelemetry: mocks.telemetry,
  getSyncQueueAlertCounts: mocks.alerts,
  listRecentSyncQueueOperations: mocks.operations,
}));
const telemetry = {
  pending: 2,
  failed: 0,
  retrying: 0,
  conflict: 0,
  batchSize: 25,
  runtimeState: 'ok',
  readState: 'ok',
};
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => {
    resolve = yes;
  });
  return { promise, resolve };
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.telemetry.mockResolvedValue(telemetry);
  mocks.operations.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  setSessionGeneration(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});
let visibility: DocumentVisibilityState;
const setVisibility = async (next: DocumentVisibilityState) => {
  visibility = next;
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
};
describe('sync queue monitor polling', () => {
  it.each([true, false])(
    'shares one store-event read with the banner (banner first %s)',
    async first => {
      mocks.alerts.mockResolvedValue({ failed: 0, conflict: 0 });
      const banner = () => renderHook(() => useSyncQueueAlertCounts());
      const early = first ? banner() : null;
      const monitor = renderHook(() => useSyncQueueMonitor({ operationLimit: 0 }));
      const view = early ?? banner();
      await act(async () => vi.dynamicImportSettled());
      expect(mocks.alerts).not.toHaveBeenCalled();
      const change = () =>
        act(async () => {
          window.dispatchEvent(new Event(DAILY_RECORD_STORE_CHANGED_EVENT));
          await vi.dynamicImportSettled();
        });
      mocks.telemetry.mockResolvedValueOnce({ ...telemetry, conflict: 1 });
      await change();
      expect(view.result.current.conflict).toBe(1);
      expect(monitor.result.current.stats.conflict).toBe(1);
      expect(mocks.alerts).not.toHaveBeenCalled();
      mocks.telemetry.mockResolvedValueOnce({ ...telemetry, readState: 'unavailable' });
      mocks.alerts.mockResolvedValueOnce({ failed: 1, conflict: 1 });
      await change();
      expect(view.result.current).toEqual({ failed: 1, conflict: 1 });
      expect(mocks.alerts).toHaveBeenCalledTimes(1);
      monitor.unmount();
      await change();
      expect(view.result.current.conflict).toBe(0);
      expect(mocks.alerts).toHaveBeenCalledTimes(2);
    }
  );

  it('uses a safety poll at rest and follows a burst during an in-flight read once', async () => {
    mocks.telemetry.mockResolvedValue({ ...telemetry, pending: 0 });
    const view = renderHook(() => useSyncQueueMonitor({ operationLimit: 0 }));
    await act(async () => vi.advanceTimersByTimeAsync(600_000));
    expect(mocks.telemetry).toHaveBeenCalledTimes(21);
    const pending = deferred<typeof telemetry>();
    mocks.telemetry
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue({ ...telemetry, conflict: 1 });
    await act(async () => {
      for (let i = 0; i < 5; i++) window.dispatchEvent(new Event(DAILY_RECORD_STORE_CHANGED_EVENT));
      expect(mocks.telemetry).toHaveBeenCalledTimes(22);
      pending.resolve(telemetry);
    });
    expect(view.result.current.stats.conflict).toBe(1);
    expect(mocks.telemetry).toHaveBeenCalledTimes(23);
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(mocks.telemetry).toHaveBeenCalledTimes(24);
    expect(mocks.operations).not.toHaveBeenCalled();
  });

  it('uses the safety interval while only stopped sends remain and refreshes immediately on a change', async () => {
    mocks.telemetry.mockResolvedValue({ ...telemetry, pending: 0, conflict: 1 });
    const view = renderHook(() => useSyncQueueMonitor({ operationLimit: 0 }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    await act(async () => vi.advanceTimersByTimeAsync(600_000));
    expect(mocks.telemetry).toHaveBeenCalledTimes(21);
    expect(view.result.current.stats.conflict).toBe(1);
    mocks.telemetry.mockResolvedValue(telemetry);
    await act(async () => {
      window.dispatchEvent(new Event(DAILY_RECORD_STORE_CHANGED_EVENT));
    });
    expect(view.result.current.stats.pending).toBe(2);
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(mocks.telemetry).toHaveBeenCalledTimes(23);
  });

  it('updates recovery actions even when the same row keeps its status and timestamp', async () => {
    const row = {
      id: 1,
      status: 'FAILED',
      type: 'UPDATE_DAILY_RECORD',
      timestamp: 1,
      retryCount: 0,
    };
    mocks.operations.mockResolvedValue([row]);
    const view = renderHook(() => useSyncQueueMonitor());
    await act(async () => vi.advanceTimersByTimeAsync(0));
    const initial = view.result.current.operations;
    await act(async () => view.result.current.refresh());
    expect(view.result.current.operations).toBe(initial);
    mocks.operations.mockResolvedValue([{ ...row, projectionReleased: true }]);
    await act(async () => view.result.current.refresh());
    expect(view.result.current.operations[0]?.projectionReleased).toBe(true);
  });

  it('keeps conflicts visible without polling details until the panel opens', async () => {
    const view = renderHook((limit: number) => useSyncQueueMonitor({ operationLimit: limit }), {
      initialProps: 0,
    });
    await act(async () => vi.advanceTimersByTimeAsync(0));
    mocks.telemetry.mockResolvedValue({ ...telemetry, pending: 0, conflict: 1 });
    await act(async () => vi.advanceTimersByTimeAsync(600_000));
    expect(mocks.operations).not.toHaveBeenCalled();
    expect(view.result.current.stats.conflict).toBe(1);
    expect(view.result.current.hasQueueIssues).toBe(true);
    view.rerender(13);
    expect(mocks.operations).toHaveBeenCalledWith(13);
    view.rerender(0);
    await act(async () => vi.advanceTimersByTimeAsync(8_000));
    expect(mocks.operations).toHaveBeenCalledOnce();
    expect(view.result.current.operations).toEqual([]);
  });
  it('lets a slow periodic read finish without overlapping or starving its result', async () => {
    const pending = deferred<typeof telemetry>();
    mocks.telemetry.mockReturnValueOnce(pending.promise);
    const view = renderHook(() => useSyncQueueMonitor());
    await act(async () => vi.advanceTimersByTimeAsync(16_000));
    expect(mocks.telemetry).toHaveBeenCalledTimes(1);
    expect(mocks.operations).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(telemetry));
    expect(view.result.current.stats.pending).toBe(2);
    mocks.telemetry.mockResolvedValueOnce({ ...telemetry, pending: 3 });
    await act(async () => vi.advanceTimersByTimeAsync(4_000));
    expect(mocks.telemetry).toHaveBeenCalledTimes(2);
    expect(view.result.current.stats.pending).toBe(3);
    view.unmount();
    await act(async () => vi.advanceTimersByTimeAsync(8_000));
    expect(mocks.telemetry).toHaveBeenCalledTimes(2);
  });
  it('invalidates a read when disabled and resumes with fresh data when enabled', async () => {
    const pending = deferred<typeof telemetry>();
    mocks.telemetry.mockReturnValueOnce(pending.promise);
    const view = renderHook(({ enabled }) => useSyncQueueMonitor({ enabled }), {
      initialProps: { enabled: true },
    });
    view.rerender({ enabled: false });
    await act(async () => {
      pending.resolve(telemetry);
      await vi.advanceTimersByTimeAsync(16_000);
    });
    expect(view.result.current.stats.pending).toBe(0);
    expect(mocks.telemetry).toHaveBeenCalledTimes(1);
    view.rerender({ enabled: true });
    await act(async () => undefined);
    expect(view.result.current.stats.pending).toBe(2);
    expect(mocks.telemetry).toHaveBeenCalledTimes(2);
  });
  it('resumes periodic reads after both data sources fail', async () => {
    mocks.telemetry.mockRejectedValueOnce(new Error('synthetic telemetry failure'));
    mocks.operations.mockRejectedValueOnce(new Error('synthetic operations failure'));
    const view = renderHook(() => useSyncQueueMonitor());
    await act(async () => undefined);
    expect(view.result.current.stats.readState).toBe('unavailable');
    await act(async () => vi.advanceTimersByTimeAsync(4_000));
    expect(mocks.telemetry).toHaveBeenCalledTimes(2);
    expect(view.result.current.stats.readState).toBe('ok');
    expect(view.result.current.stats.pending).toBe(2);
  });

  it('resumes polling after manual recovery without waiting for a superseded read', async () => {
    const old = deferred<typeof telemetry>();
    const next = deferred<typeof telemetry>();
    mocks.telemetry
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({ ...telemetry, pending: 5 })
      .mockReturnValueOnce(next.promise);
    const view = renderHook(() => useSyncQueueMonitor());
    await act(async () => view.result.current.refresh());
    expect(view.result.current.stats.pending).toBe(5);
    await act(async () => vi.advanceTimersByTimeAsync(4_000));
    expect(mocks.telemetry).toHaveBeenCalledTimes(3);
    await act(async () => old.resolve(telemetry));
    await act(async () => vi.advanceTimersByTimeAsync(4_000));
    expect(mocks.telemetry).toHaveBeenCalledTimes(3);
    expect(view.result.current.stats.pending).toBe(5);
    await act(async () => next.resolve({ ...telemetry, pending: 6 }));
    expect(view.result.current.stats.pending).toBe(6);
  });

  it('waits for a slow manual refresh before starting another automatic read', async () => {
    const old = deferred<typeof telemetry>();
    const manual = deferred<typeof telemetry>();
    mocks.telemetry.mockReturnValueOnce(old.promise).mockReturnValueOnce(manual.promise);
    const view = renderHook(() => useSyncQueueMonitor());
    let work!: Promise<void>;
    act(() => {
      work = view.result.current.refresh();
    });
    await act(async () => vi.advanceTimersByTimeAsync(16_000));
    expect(mocks.telemetry).toHaveBeenCalledTimes(2);
    await act(async () => {
      manual.resolve({ ...telemetry, pending: 5 });
      await work;
    });
    expect(view.result.current.stats.pending).toBe(5);
    await act(async () => old.resolve(telemetry));
    expect(view.result.current.stats.pending).toBe(5);
    await act(async () => vi.advanceTimersByTimeAsync(4_000));
    expect(mocks.telemetry).toHaveBeenCalledTimes(3);
  });

  it('still allows an explicit refresh to supersede a pending periodic read', async () => {
    const pending = deferred<typeof telemetry>();
    mocks.telemetry.mockReturnValueOnce(pending.promise);
    const view = renderHook(() => useSyncQueueMonitor());
    mocks.telemetry.mockResolvedValueOnce({ ...telemetry, pending: 5 });
    await act(async () => view.result.current.refresh());
    expect(view.result.current.stats.pending).toBe(5);
    await act(async () => pending.resolve(telemetry));
    expect(view.result.current.stats.pending).toBe(5);
  });

  it('stops reading while the tab is hidden and reads once when it returns', async () => {
    visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    const view = renderHook(() => useSyncQueueMonitor());
    await act(async () => vi.advanceTimersByTimeAsync(8_000));
    expect(mocks.telemetry).toHaveBeenCalledTimes(3);

    await setVisibility('hidden');
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(mocks.telemetry).toHaveBeenCalledTimes(3);
    expect(mocks.operations).toHaveBeenCalledTimes(3);

    mocks.telemetry.mockResolvedValue({ ...telemetry, pending: 4 });
    await setVisibility('visible');
    expect(mocks.telemetry).toHaveBeenCalledTimes(4);
    expect(view.result.current.stats.pending).toBe(4);
    await act(async () => vi.advanceTimersByTimeAsync(4_000));
    expect(mocks.telemetry).toHaveBeenCalledTimes(5);
  });

  it('waits for the tab to be visible before the first read', async () => {
    visibility = 'hidden';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    renderHook(() => useSyncQueueMonitor());
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(mocks.telemetry).not.toHaveBeenCalled();

    await setVisibility('visible');
    expect(mocks.telemetry).toHaveBeenCalledTimes(1);
  });

  it('discards a read that finishes after the tab was hidden', async () => {
    visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    const slow = deferred<typeof telemetry>();
    mocks.telemetry.mockReturnValueOnce(slow.promise);
    const view = renderHook(() => useSyncQueueMonitor());
    await setVisibility('hidden');
    await act(async () => slow.resolve({ ...telemetry, pending: 9 }));
    expect(view.result.current.stats.pending).toBe(0);

    await setVisibility('visible');
    expect(view.result.current.stats.pending).toBe(2);
  });
});

it('shares one initial and one periodic read per interval in an idle census', async () => {
  mocks.telemetry.mockResolvedValue({ ...telemetry, pending: 0 });
  mocks.alerts.mockResolvedValue({ failed: 0, conflict: 0 });
  renderHook(() => useSyncQueueAlertCounts());
  renderHook(() => useSyncQueueMonitor({ operationLimit: 0 }));
  await act(async () => vi.dynamicImportSettled());
  for (let i = 0; i < 20; i++) {
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    await act(async () => vi.dynamicImportSettled());
  }
  expect(mocks.telemetry.mock.calls.length + mocks.alerts.mock.calls.length).toBe(21);
  expect(mocks.operations).not.toHaveBeenCalled();
});

it('discards visible operations and late reads from the previous session', async () => {
  mocks.operations.mockResolvedValueOnce([{ id: 'previous' }]);
  const view = renderHook(() => useSyncQueueMonitor());
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(view.result.current.operations).toHaveLength(1);
  const old = deferred<typeof telemetry>();
  mocks.telemetry.mockReturnValueOnce(old.promise);
  await act(async () => vi.advanceTimersByTimeAsync(4000));
  act(() => setSessionGeneration('another-session'));
  expect(view.result.current.operations).toEqual([]);
  expect(view.result.current.stats.pending).toBe(0);
  await act(async () => old.resolve({ ...telemetry, pending: 9 }));
  expect(view.result.current.stats.pending).toBe(2);
  expect(view.result.current.operations).toEqual([]);
});

it('reuses one follow-up read after a burst while the shared read is pending', async () => {
  const first = Promise.withResolvers<typeof telemetry>();
  mocks.telemetry.mockReturnValueOnce(first.promise).mockResolvedValue(telemetry);
  mocks.alerts.mockResolvedValue({ failed: 0, conflict: 0 });
  renderHook(() => useSyncQueueAlertCounts());
  renderHook(() => useSyncQueueMonitor({ operationLimit: 0 }));
  await act(async () => vi.dynamicImportSettled());
  for (let i = 0; i < 3; i++) window.dispatchEvent(new Event(DAILY_RECORD_STORE_CHANGED_EVENT));
  await act(async () => {
    first.resolve(telemetry);
    await vi.dynamicImportSettled();
  });
  expect(mocks.telemetry).toHaveBeenCalledTimes(2);
  expect(mocks.alerts).not.toHaveBeenCalled();
});
