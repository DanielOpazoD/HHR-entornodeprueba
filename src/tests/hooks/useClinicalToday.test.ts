// @vitest-environment jsdom
import { renderHook, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useClinicalToday } from '@/hooks/useClinicalToday';

// In Rapa Nui (UTC-6 in June): 11:00Z is 05:00 local (still clinical day 2026-06-28);
// 18:00Z is 12:00 local (clinical day 2026-06-29).
const BEFORE_ROLLOVER = new Date('2026-06-29T11:00:00Z');
const AFTER_ROLLOVER = new Date('2026-06-29T18:00:00Z');

describe('useClinicalToday', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(BEFORE_ROLLOVER);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('shares one minute timer and releases it after the last consumer leaves', () => {
    const n = vi.getTimerCount();
    const a = renderHook(() => useClinicalToday());
    const b = renderHook(() => useClinicalToday());
    expect(vi.getTimerCount()).toBe(n + 1);
    a.unmount();
    expect(vi.getTimerCount()).toBe(n + 1);
    b.unmount();
    expect(vi.getTimerCount()).toBe(n);
  });
  it('skips hidden ticks and catches up on focus', () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const { result } = renderHook(() => useClinicalToday());
    vi.setSystemTime(AFTER_ROLLOVER);
    act(() => {
      vi.advanceTimersByTime(120_000);
    });
    expect(result.current).toBe('2026-06-28');
    visibility.mockReturnValue('visible');
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(result.current).toBe('2026-06-29');
  });

  it('returns the initial clinical day', () => {
    const { result } = renderHook(() => useClinicalToday());
    expect(result.current).toBe('2026-06-28');
  });

  it('advances on the poll interval when the clinical day rolls over', () => {
    const { result } = renderHook(() => useClinicalToday());
    expect(result.current).toBe('2026-06-28');

    vi.setSystemTime(AFTER_ROLLOVER);
    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    expect(result.current).toBe('2026-06-29');
  });

  it('advances when the tab regains visibility (left open overnight)', () => {
    const { result } = renderHook(() => useClinicalToday());

    vi.setSystemTime(AFTER_ROLLOVER);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(result.current).toBe('2026-06-29');
  });
});
