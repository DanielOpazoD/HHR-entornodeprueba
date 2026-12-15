// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  useSyncQueueAlertCounts,
  type SyncQueueAlertCounts,
} from '@/hooks/useSyncQueueAlertCounts';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { DAILY_RECORD_STORE_CHANGED_EVENT } from '@/services/storage/indexeddb/indexedDbRecordEvents';

const queue = vi.hoisted(() => ({ read: vi.fn(), notify: () => {} }));
vi.mock('@/services/storage/sync', () => ({ getSyncQueueAlertCounts: queue.read }));
vi.mock('@/services/storage/sync/syncBroadcastChannel', () => ({
  onSyncBroadcastMessage: (
    cb: (message: { type: string; detail: { operation: string } }) => void
  ) => {
    queue.notify = () => cb({ type: 'DAILY_RECORD_STORE_CHANGED', detail: { operation: 'save' } });
    return () => {
      queue.notify = () => {};
    };
  },
}));
const clear = { failed: 0, conflict: 0 };
const conflict = { failed: 0, conflict: 1 };
const settle = () =>
  act(async () => {
    await vi.dynamicImportSettled();
  });
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  queue.read.mockResolvedValue(conflict);
});
afterEach(() => {
  cleanup();
  setSessionGeneration(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it.each(['broadcast', 'store'])(
  'coalesces a burst of %s events during a read into one immediate follow-up',
  async source => {
    const first = Promise.withResolvers<SyncQueueAlertCounts>();
    queue.read.mockReturnValueOnce(first.promise);
    const { result } = renderHook(() => useSyncQueueAlertCounts());
    await settle();
    for (let i = 0; i < 3; i++) {
      if (source === 'store') window.dispatchEvent(new Event(DAILY_RECORD_STORE_CHANGED_EVENT));
      else queue.notify();
    }
    expect(queue.read).toHaveBeenCalledTimes(1);
    first.resolve(clear);
    await settle();
    expect(queue.read).toHaveBeenCalledTimes(2);
    expect(result.current).toEqual(conflict);
  }
);

it('waits for the tab to be visible and drops pending work on unmount', async () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  const first = Promise.withResolvers<SyncQueueAlertCounts>();
  queue.read.mockReturnValueOnce(first.promise);
  const { unmount } = renderHook(() => useSyncQueueAlertCounts());
  queue.notify();
  await settle();
  expect(queue.read).not.toHaveBeenCalled();
  visibility.mockReturnValue('visible');
  document.dispatchEvent(new Event('visibilitychange'));
  await settle();
  queue.notify();
  unmount();
  first.resolve(clear);
  await settle();
  expect(queue.read).toHaveBeenCalledTimes(1);
});

it('retains an alert after a read failure and clears it after a successful poll', async () => {
  const { result } = renderHook(() => useSyncQueueAlertCounts());
  await settle();
  queue.read.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(clear);
  queue.notify();
  await settle();
  expect(result.current).toEqual(conflict);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30000);
  });
  await settle();
  expect(result.current).toEqual(clear);
});

it('resets visible counts on session change and rejects late results from the old session', async () => {
  const { result, rerender } = renderHook((enabled: boolean) => useSyncQueueAlertCounts(enabled), {
    initialProps: false,
  });
  await settle();
  expect(queue.read).not.toHaveBeenCalled();
  rerender(true);
  await settle();
  expect(result.current).toEqual(conflict);
  const previous = Promise.withResolvers<SyncQueueAlertCounts>();
  queue.read
    .mockReturnValueOnce(previous.promise)
    .mockResolvedValueOnce({ failed: 1, conflict: 0 });
  queue.notify();
  await settle();
  act(() => setSessionGeneration('synthetic-other'));
  expect(result.current).toEqual(clear);
  previous.resolve(conflict);
  await settle();
  expect(result.current).toEqual({ failed: 1, conflict: 0 });
});

it('shares alert-only reads for mounts, updates and retries across two open views', async () => {
  const first = renderHook(() => useSyncQueueAlertCounts());
  const second = renderHook(() => useSyncQueueAlertCounts());
  await settle();
  expect(queue.read).toHaveBeenCalledTimes(1);
  queue.read.mockRejectedValueOnce(new Error('offline'));
  window.dispatchEvent(new Event(DAILY_RECORD_STORE_CHANGED_EVENT));
  await settle();
  expect(queue.read).toHaveBeenCalledTimes(2);
  expect(first.result.current).toEqual(conflict);
  expect(second.result.current).toEqual(conflict);
  queue.read.mockResolvedValue(clear);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  await settle();
  expect(queue.read).toHaveBeenCalledTimes(3);
  expect(first.result.current).toEqual(clear);
  expect(second.result.current).toEqual(clear);
});
