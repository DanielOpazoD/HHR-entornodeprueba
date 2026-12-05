// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCensusStartupReady, useIdleReady } from '@/hooks/useDeferredStartupReady';

type IdleWindow = Window & {
  requestIdleCallback?: (callback: IdleRequestCallback, options?: IdleRequestOptions) => number;
  cancelIdleCallback?: (handle: number) => void;
};

describe('useDeferredStartupReady', () => {
  const originalRequestIdleCallback = (window as IdleWindow).requestIdleCallback;
  const originalCancelIdleCallback = (window as IdleWindow).cancelIdleCallback;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    if (originalRequestIdleCallback) {
      (window as IdleWindow).requestIdleCallback = originalRequestIdleCallback;
    } else {
      Reflect.deleteProperty(window, 'requestIdleCallback');
    }
    if (originalCancelIdleCallback) {
      (window as IdleWindow).cancelIdleCallback = originalCancelIdleCallback;
    } else {
      Reflect.deleteProperty(window, 'cancelIdleCallback');
    }
  });

  it('holds secondary startup until census settles and stays unlocked thereafter', () => {
    const { result, rerender } = renderHook(
      ({ settled }: { settled: boolean }) => useCensusStartupReady(settled, 1_500),
      { initialProps: { settled: false } }
    );

    expect(result.current).toBe(false);
    rerender({ settled: true });
    expect(result.current).toBe(true);
    // Navigating to another loading day must never re-suspend already loaded providers.
    rerender({ settled: false });
    expect(result.current).toBe(true);
  });

  it('unlocks secondary startup after the fallback ceiling when census takes longer', () => {
    const { result } = renderHook(() => useCensusStartupReady(false, 1_500));

    expect(result.current).toBe(false);
    act(() => {
      vi.advanceTimersByTime(1_499);
    });
    expect(result.current).toBe(false);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe(true);
  });

  it('defers work until requestIdleCallback fires when supported', () => {
    let idleCallback: IdleRequestCallback | null = null;
    const cancelSpy = vi.fn();
    (window as IdleWindow).requestIdleCallback = vi.fn(cb => {
      idleCallback = cb;
      return 42;
    });
    (window as IdleWindow).cancelIdleCallback = cancelSpy;

    const { result, unmount } = renderHook(() => useIdleReady(true, 500));
    expect(result.current).toBe(false);
    expect((window as IdleWindow).requestIdleCallback).toHaveBeenCalledWith(expect.any(Function), {
      timeout: 500,
    });

    act(() => {
      idleCallback?.({ didTimeout: false, timeRemaining: () => 50 });
    });
    expect(result.current).toBe(true);

    unmount();
    expect(cancelSpy).toHaveBeenCalledWith(42);
  });
});
