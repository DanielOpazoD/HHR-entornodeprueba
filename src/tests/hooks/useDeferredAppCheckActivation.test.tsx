// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDeferredAppCheckActivation } from '@/hooks/useDeferredAppCheckActivation';
import {
  getDailyRecordLastRemoteConfirmedAt,
  markDailyRecordRemoteConfirmed,
  resetDailyRecordFreshnessGateForTests,
  subscribeDailyRecordFreshness,
} from '@/hooks/controllers/dailyRecordFreshnessGateController';

type IdleCallbackWindow = Omit<Window, 'requestIdleCallback' | 'cancelIdleCallback'> & {
  requestIdleCallback?: (cb: IdleRequestCallback, options?: IdleRequestOptions) => number;
  cancelIdleCallback?: (handle: number) => void;
};

describe('useDeferredAppCheckActivation', () => {
  const originalRequestIdleCallback = (window as IdleCallbackWindow).requestIdleCallback;
  const originalCancelIdleCallback = (window as IdleCallbackWindow).cancelIdleCallback;

  beforeEach(() => {
    vi.useFakeTimers();
    resetDailyRecordFreshnessGateForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    (window as IdleCallbackWindow).requestIdleCallback = originalRequestIdleCallback;
    (window as IdleCallbackWindow).cancelIdleCallback = originalCancelIdleCallback;
  });

  it('waits until ready and browser idle before activating once', () => {
    const idleCallbacks: IdleRequestCallback[] = [];
    (window as IdleCallbackWindow).requestIdleCallback = cb => {
      idleCallbacks.push(cb);
      return idleCallbacks.length;
    };
    (window as IdleCallbackWindow).cancelIdleCallback = vi.fn();

    const activate = vi.fn().mockResolvedValue(null);
    const { rerender } = renderHook(
      ({ enabled, ready }) =>
        useDeferredAppCheckActivation({
          enabled,
          ready,
          idleTimeoutMs: 1_500,
          activate,
        }),
      { initialProps: { enabled: true, ready: false } }
    );

    expect(activate).not.toHaveBeenCalled();
    expect(idleCallbacks).toHaveLength(0);

    rerender({ enabled: true, ready: true });
    expect(activate).not.toHaveBeenCalled();
    expect(idleCallbacks).toHaveLength(1);

    act(() => {
      idleCallbacks[0]({ didTimeout: false, timeRemaining: () => 20 } as IdleDeadline);
    });
    expect(activate).toHaveBeenCalledTimes(1);

    rerender({ enabled: true, ready: true });
    expect(activate).toHaveBeenCalledTimes(1);
  });

  it('activates via bounded fallbackMs when remote confirmation never arrives', () => {
    (window as IdleCallbackWindow).requestIdleCallback = undefined;
    (window as IdleCallbackWindow).cancelIdleCallback = undefined;

    const activate = vi.fn().mockResolvedValue(null);
    renderHook(() =>
      useDeferredAppCheckActivation({
        enabled: true,
        ready: false,
        fallbackMs: 4_000,
        activate,
      })
    );

    act(() => {
      vi.advanceTimersByTime(3_999);
    });
    expect(activate).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(activate).toHaveBeenCalledTimes(1);
  });

  it('activates immediately on standalone routes without waiting for idle', () => {
    const requestIdleCallback = vi.fn();
    (window as IdleCallbackWindow).requestIdleCallback = requestIdleCallback;

    const activate = vi.fn().mockResolvedValue(null);
    renderHook(() =>
      useDeferredAppCheckActivation({
        enabled: true,
        ready: true,
        immediate: true,
        activate,
      })
    );

    expect(activate).toHaveBeenCalledTimes(1);
    expect(requestIdleCallback).not.toHaveBeenCalled();
  });

  it('notifies freshness subscribers on the first remote confirmation of a date', () => {
    const date = '2026-12-03';
    const listener = vi.fn();
    const unsubscribe = subscribeDailyRecordFreshness(listener);

    expect(getDailyRecordLastRemoteConfirmedAt(date)).toBeUndefined();

    markDailyRecordRemoteConfirmed(date, {
      source: 'subscription',
      confirmedAt: 1_700_000_000_000,
    });

    expect(getDailyRecordLastRemoteConfirmedAt(date)).toBe(1_700_000_000_000);
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
  });
});
