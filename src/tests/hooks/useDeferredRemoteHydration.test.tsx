// @vitest-environment jsdom
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDeferredRemoteHydration } from '@/hooks/useDailyRecordSyncQuerySupport';
import {
  getDailyRecordQueryKey,
  prefetchLocalDailyRecord,
} from '@/hooks/controllers/dailyRecordQueryController';

describe('useDeferredRemoteHydration and prefetchLocalDailyRecord', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    vi.useFakeTimers();
  });

  afterEach(() => {
    queryClient.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );

  it('defers remote hydration on the initial opening day but promotes immediately on manual day changes', () => {
    let idleCallback: IdleRequestCallback | null = null;
    vi.stubGlobal('requestIdleCallback', (cb: IdleRequestCallback) => {
      idleCallback = cb;
      return 1;
    });
    vi.stubGlobal('cancelIdleCallback', vi.fn());

    const { result, rerender } = renderHook(
      ({ date }: { date: string }) => useDeferredRemoteHydration(date, 'ready'),
      { initialProps: { date: '2026-12-03' }, wrapper }
    );

    // Initial opening day waits for idle so local paint wins the first frame.
    expect(result.current).toBe('local_only');
    expect(idleCallback).not.toBeNull();

    // Navigating manually to another day promotes immediately without idle delay.
    rerender({ date: '2026-12-02' });
    expect(result.current).toBe('ready');

    // Returning to the opening day after idle settles also stays ready.
    rerender({ date: '2026-12-03' });
    act(() => {
      idleCallback?.({ didTimeout: false, timeRemaining: () => 50 });
    });
    expect(result.current).toBe('ready');
  });

  it('cancels the timer for a day left before idle and waits again on return', () => {
    vi.stubGlobal('requestIdleCallback', undefined);
    const opening = '2026-12-03';
    const { result, rerender } = renderHook(date => useDeferredRemoteHydration(date, 'ready'), {
      initialProps: opening,
      wrapper,
    });
    act(() => {
      vi.advanceTimersByTime(100);
    });
    rerender('2026-12-02');
    act(() => {
      vi.advanceTimersByTime(100);
    });
    rerender(opening);
    expect(result.current).toBe('local_only');
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(result.current).toBe('ready');
  });

  it('prefetchLocalDailyRecord warms uncached days strictly from local storage and skips cached days', async () => {
    const getForDateWithMeta = vi.fn().mockResolvedValue({
      record: { date: '2026-12-02', beds: {}, lastUpdated: '2026-12-02T12:00:00Z' },
      sourceOfTruth: 'local',
      consistencyState: 'local_only',
      serverConfirmed: false,
      retryability: 'not_applicable',
      recoveryAction: 'none',
      conflictSummary: null,
      observabilityTags: ['daily_record', 'read'],
      repairApplied: false,
    });

    await prefetchLocalDailyRecord(queryClient, { getForDateWithMeta }, '2026-12-02');
    expect(getForDateWithMeta).toHaveBeenCalledTimes(1);
    expect(getForDateWithMeta).toHaveBeenCalledWith('2026-12-02', false);
    expect(queryClient.getQueryData(getDailyRecordQueryKey('2026-12-02'))).toBeDefined();

    // Second prefetch on an already cached day is a no-op.
    await prefetchLocalDailyRecord(queryClient, { getForDateWithMeta }, '2026-12-02');
    expect(getForDateWithMeta).toHaveBeenCalledTimes(1);
  });
});
