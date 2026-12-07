// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const listeners = new Set<(fallbackMode: boolean) => void>();

vi.mock('@/services/storage/indexeddb/indexedDbCore', () => ({
  isDatabaseInFallbackMode: vi.fn(),
  subscribeDatabaseFallbackMode: vi.fn((listener: (fallbackMode: boolean) => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }),
}));

import {
  isDatabaseInFallbackMode,
  subscribeDatabaseFallbackMode,
} from '@/services/storage/indexeddb/indexedDbCore';
import { useDatabaseFallbackStatus } from '@/hooks/useDatabaseFallbackStatus';

describe('useDatabaseFallbackStatus', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listeners.clear();
    window.__HHR_E2E_OVERRIDE__ = undefined;
  });

  afterEach(() => {
    window.__HHR_E2E_OVERRIDE__ = undefined;
  });

  it('returns current fallback state', () => {
    vi.mocked(isDatabaseInFallbackMode).mockReturnValue(true);

    const { result } = renderHook(() => useDatabaseFallbackStatus());

    expect(result.current).toBe(true);
  });

  it('updates immediately when IndexedDB notifies a fallback transition without interval polling', () => {
    let fallback = false;
    vi.mocked(isDatabaseInFallbackMode).mockImplementation(() => fallback);
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');

    const { result, unmount } = renderHook(() => useDatabaseFallbackStatus());
    expect(result.current).toBe(false);
    expect(setIntervalSpy).not.toHaveBeenCalled();

    act(() => {
      fallback = true;
      listeners.forEach(listener => listener(true));
    });

    expect(result.current).toBe(true);

    unmount();
    expect(listeners.size).toBe(0);
    setIntervalSpy.mockRestore();
  });

  it('does not expose intentional E2E mock storage as degraded fallback', () => {
    vi.mocked(isDatabaseInFallbackMode).mockReturnValue(true);
    window.__HHR_E2E_OVERRIDE__ = {};

    const { result } = renderHook(() => useDatabaseFallbackStatus());

    expect(result.current).toBe(false);

    act(() => {
      listeners.forEach(listener => listener(true));
    });

    expect(result.current).toBe(false);
    expect(isDatabaseInFallbackMode).toHaveBeenCalled();
  });

  it('exposes a real fallback after an E2E override is removed and tab becomes visible', () => {
    vi.mocked(isDatabaseInFallbackMode).mockReturnValue(true);
    window.__HHR_E2E_OVERRIDE__ = {};

    const { result } = renderHook(() => useDatabaseFallbackStatus());
    expect(result.current).toBe(false);

    act(() => {
      window.__HHR_E2E_OVERRIDE__ = undefined;
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(result.current).toBe(true);
  });

  it('does not subscribe when disabled', () => {
    let fallback = false;
    vi.mocked(isDatabaseInFallbackMode).mockImplementation(() => fallback);

    const { result } = renderHook(() => useDatabaseFallbackStatus({ enabled: false }));

    expect(result.current).toBe(false);
    expect(subscribeDatabaseFallbackMode).not.toHaveBeenCalled();

    act(() => {
      fallback = true;
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(result.current).toBe(false);
    expect(isDatabaseInFallbackMode).toHaveBeenCalledTimes(1);
  });

  it('re-checks fallback state when returning to a visible document', () => {
    let fallback = false;
    vi.mocked(isDatabaseInFallbackMode).mockImplementation(() => fallback);

    const visibilityStateDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });

    const { result } = renderHook(() => useDatabaseFallbackStatus());
    expect(result.current).toBe(false);

    act(() => {
      fallback = true;
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(result.current).toBe(false);

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });

    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(result.current).toBe(true);

    if (visibilityStateDescriptor) {
      Object.defineProperty(document, 'visibilityState', visibilityStateDescriptor);
    }
  });
});
