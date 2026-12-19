// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { focusManager, onlineManager } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from '@/config/queryClient';
import { useStaffUsage } from '@/hooks/useStaffUsage';
import {
  createQueryClientTestWrapper,
  alwaysRefetchDefaults,
} from '@/tests/utils/queryClientTestUtils';

const db = vi.hoisted(() => ({ each: vi.fn(), limit: vi.fn() }));
vi.mock('@/services/storage/indexeddb/indexedDbCore', () => ({
  ensureDbReady: vi.fn().mockResolvedValue(undefined),
  hospitalDB: { dailyRecords: { orderBy: () => ({ reverse: () => ({ limit: db.limit }) }) } },
}));

const mockStreamRecords = (records: Array<Record<string, unknown>>) => {
  db.each.mockImplementation(async (callback: (record: Record<string, unknown>) => void) => {
    for (const record of records) callback(record);
  });
};

describe('useStaffUsage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.limit.mockReturnValue({ each: db.each });
  });

  it('bounds local reads and reuses them when the identity catalogue changes', async () => {
    mockStreamRecords([{ nursesDayShift: ['Ana Soto'], tensDayShift: ['Berta Perez'] }]);
    const { wrapper } = createQueryClientTestWrapper();
    const { result, rerender } = renderHook(
      ({ full }: { full: boolean }) =>
        useStaffUsage(
          full
            ? [{ key: 'nurse:a', role: 'nurse', name: 'Ana Soto Diaz', aliases: ['Ana Soto'] }]
            : []
        ),
      { wrapper, initialProps: { full: false } }
    );
    await waitFor(() => expect(result.current.nurse['text:ana soto']).toBe(1));
    expect(db.limit).toHaveBeenCalledWith(90);
    rerender({ full: true });
    expect(result.current.nurse['nurse:a']).toBe(1);
    expect(result.current.tens['text:berta perez']).toBe(1);
    expect(db.each).toHaveBeenCalledTimes(1);
  });

  it('falls back to no ranking when local history is unavailable', async () => {
    db.each.mockRejectedValue(new Error('offline local storage'));
    const { wrapper } = createQueryClientTestWrapper();
    const { result } = renderHook(() => useStaffUsage([]), { wrapper });
    await waitFor(() => expect(db.each).toHaveBeenCalledTimes(1));
    expect(result.current).toEqual({ nurse: {}, tens: {} });
  });

  it('reads the 90 censuses once per session, not on tab returns or reconnects', async () => {
    mockStreamRecords([{ nursesDayShift: ['Ana Soto'], tensDayShift: [] }]);
    // Worst case: refetch even fresh data on every tab return and reconnect, so only the
    // query's own options can prevent the extra read.
    const { queryClient, wrapper } = createQueryClientTestWrapper({
      config: { defaultOptions: alwaysRefetchDefaults },
    });
    const { result } = renderHook(() => useStaffUsage([]), { wrapper });
    await waitFor(() => expect(result.current.nurse['text:ana soto']).toBe(1));

    try {
      await act(async () => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
        onlineManager.setOnline(false);
        onlineManager.setOnline(true);
        // What the staleness guard does when the tab returns after a while.
        await queryClient.invalidateQueries({ queryKey: queryKeys.staff.all });
      });
      expect(db.each).toHaveBeenCalledTimes(1);
      expect(result.current.nurse['text:ana soto']).toBe(1);
    } finally {
      focusManager.setFocused(undefined);
      onlineManager.setOnline(true);
      queryClient.clear();
    }
  });

  it('defers the 90-day IndexedDB scan until browser idle when requestIdleCallback is available', async () => {
    mockStreamRecords([{ nursesDayShift: ['Ana Soto'], tensDayShift: [] }]);
    type IdleWindow = Window & {
      requestIdleCallback?: (cb: IdleRequestCallback, opts?: IdleRequestOptions) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    const originalRic = (window as IdleWindow).requestIdleCallback;
    const originalCancel = (window as IdleWindow).cancelIdleCallback;
    let scheduled: IdleRequestCallback | null = null;
    (window as IdleWindow).requestIdleCallback = vi.fn(cb => {
      scheduled = cb;
      return 7;
    });
    (window as IdleWindow).cancelIdleCallback = vi.fn();

    try {
      const { wrapper } = createQueryClientTestWrapper();
      const { result } = renderHook(() => useStaffUsage([]), { wrapper });

      expect(db.each).not.toHaveBeenCalled();
      expect(result.current).toEqual({ nurse: {}, tens: {} });

      act(() => {
        scheduled?.({ didTimeout: false, timeRemaining: () => 40 });
      });

      await waitFor(() => expect(result.current.nurse['text:ana soto']).toBe(1));
      expect(db.each).toHaveBeenCalledTimes(1);
    } finally {
      if (originalRic) (window as IdleWindow).requestIdleCallback = originalRic;
      else Reflect.deleteProperty(window, 'requestIdleCallback');
      if (originalCancel) (window as IdleWindow).cancelIdleCallback = originalCancel;
      else Reflect.deleteProperty(window, 'cancelIdleCallback');
    }
  });
});
