// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAppState } from '@/hooks/useAppState';
describe('Clinical shift clock', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('initializes selectedShift to night at 21:00 Pacific/Easter and day at 10:00 Pacific/Easter', () => {
    vi.useFakeTimers();

    // 2026-11-05 is summer in Easter Island (UTC-5): 02:00Z on Nov 6 = 21:00 local on Nov 5
    vi.setSystemTime(new Date('2026-11-06T02:00:00.000Z'));
    const nightHook = renderHook(() => useAppState({ syncUrl: false }));
    expect(nightHook.result.current.selectedShift).toBe('night');
    nightHook.unmount();

    // 15:00Z on Nov 5 = 10:00 local in Pacific/Easter (day shift)
    vi.setSystemTime(new Date('2026-11-05T15:00:00.000Z'));
    const dayHook = renderHook(() => useAppState({ syncUrl: false }));
    expect(dayHook.result.current.selectedShift).toBe('day');
    dayHook.unmount();
  });
});
