// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import * as indexedDbCoreSupport from '@/services/storage/indexeddb/indexedDbCoreSupport';
import { useDatabaseFallbackStatus } from '@/hooks/useDatabaseFallbackStatus';

describe('useDatabaseFallbackStatus', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    indexedDbCoreSupport.setDatabaseFallbackMode(false);
    window.__HHR_E2E_OVERRIDE__ = undefined;
  });

  afterEach(() => {
    act(() => {
      indexedDbCoreSupport.setDatabaseFallbackMode(false);
    });
    window.__HHR_E2E_OVERRIDE__ = undefined;
  });

  it('returns current fallback state', () => {
    indexedDbCoreSupport.setDatabaseFallbackMode(true);

    const { result } = renderHook(() => useDatabaseFallbackStatus());

    expect(result.current).toBe(true);
  });

  it('updates immediately when IndexedDB notifies a fallback transition without interval polling', () => {
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');

    const { result, unmount } = renderHook(() => useDatabaseFallbackStatus());
    expect(result.current).toBe(false);
    expect(setIntervalSpy).not.toHaveBeenCalled();

    act(() => {
      indexedDbCoreSupport.setDatabaseFallbackMode(true);
    });

    expect(result.current).toBe(true);

    unmount();
    setIntervalSpy.mockRestore();
  });

  it('does not expose intentional E2E mock storage as degraded fallback', () => {
    indexedDbCoreSupport.setDatabaseFallbackMode(true);
    window.__HHR_E2E_OVERRIDE__ = {};

    const { result } = renderHook(() => useDatabaseFallbackStatus());

    expect(result.current).toBe(false);

    act(() => {
      indexedDbCoreSupport.setDatabaseFallbackMode(false);
      indexedDbCoreSupport.setDatabaseFallbackMode(true);
    });

    expect(result.current).toBe(false);
  });

  it('exposes a real fallback after an E2E override is removed and tab becomes visible', () => {
    indexedDbCoreSupport.setDatabaseFallbackMode(true);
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
    const subscribeSpy = vi.spyOn(indexedDbCoreSupport, 'subscribeDatabaseFallbackMode');

    const { result } = renderHook(() => useDatabaseFallbackStatus({ enabled: false }));

    expect(result.current).toBe(false);
    expect(subscribeSpy).not.toHaveBeenCalled();

    act(() => {
      indexedDbCoreSupport.setDatabaseFallbackMode(true);
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(result.current).toBe(false);
  });

  it('re-checks fallback state when returning to a visible document', () => {
    const visibilityStateDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });

    const { result } = renderHook(() => useDatabaseFallbackStatus());
    expect(result.current).toBe(false);

    act(() => {
      indexedDbCoreSupport.setDatabaseFallbackMode(true);
      document.dispatchEvent(new Event('visibilitychange'));
    });

    // Subscription already reacts immediately; verify visibility transition keeps it synchronized.
    expect(result.current).toBe(true);

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });

    act(() => {
      indexedDbCoreSupport.setDatabaseFallbackMode(false);
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(result.current).toBe(false);

    if (visibilityStateDescriptor) {
      Object.defineProperty(document, 'visibilityState', visibilityStateDescriptor);
    }
  });
});
