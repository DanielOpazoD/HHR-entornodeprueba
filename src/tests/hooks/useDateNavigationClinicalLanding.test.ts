// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveOpeningCensusDay } from '@/app-shell/bootstrap/openingCensusDay';
import { useDateNavigation } from '@/hooks/useDateNavigation';

describe('useDateNavigation — clinical-day landing', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
    vi.useFakeTimers();
    // 2026-06-29 11:00Z = 05:00 in Rapa Nui (calendar day 2026-06-29, clinical day 2026-06-28).
    vi.setSystemTime(new Date('2026-06-29T11:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('lands on the clinical day by default (not the raw calendar date)', () => {
    const { result } = renderHook(() => useDateNavigation(resolveOpeningCensusDay()));
    expect(result.current.currentDateString).toBe('2026-06-28');
  });

  it('still honors an explicit ?date= deep-link over the clinical day', () => {
    window.history.replaceState({}, '', '/?date=2026-03-14');
    const { result } = renderHook(() => useDateNavigation(resolveOpeningCensusDay()));
    expect(result.current.currentDateString).toBe('2026-03-14');
  });
});
