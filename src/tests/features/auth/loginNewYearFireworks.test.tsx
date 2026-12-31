// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createFireworks,
  MAX_FIREWORK_SPARKS,
  stepFireworks,
} from '@/features/auth/components/loginFireworksFrame';
import { isNewYearCelebrationDay } from '@/features/auth/components/newYearCelebration';

const mockUseLoginPageController = vi.fn();

vi.mock('@/features/auth/components/useLoginPageController', () => ({
  useLoginPageController: () => mockUseLoginPageController(),
}));

vi.mock('@/features/auth/components/LoginPageCard', () => ({
  LoginPageCard: () => <div data-testid="login-card" />,
}));

import { LoginPage } from '@/features/auth/components/LoginPage';

const arrangeLoginController = () => {
  mockUseLoginPageController.mockReturnValue({
    error: null,
    errorCode: null,
    isGoogleLoading: false,
    isAnyLoading: false,
    isDayGradient: false,
    canRetryGoogleSignIn: false,
    handleGoogleSignIn: vi.fn(),
    toggleBackgroundMode: vi.fn(),
  });
};

describe('New Year login fireworks', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('celebrates only on 31 December 2026 and 1 January 2027 of the hospital calendar', () => {
    // Rapa Nui is UTC-5 in summer: its 31 December starts at 05:00 UTC.
    expect(isNewYearCelebrationDay(new Date('2026-12-31T04:59:00Z'))).toBe(false);
    expect(isNewYearCelebrationDay(new Date('2026-12-31T05:00:00Z'))).toBe(true);
    expect(isNewYearCelebrationDay(new Date('2027-01-01T12:00:00Z'))).toBe(true);
    expect(isNewYearCelebrationDay(new Date('2027-01-02T04:59:00Z'))).toBe(true);
    expect(isNewYearCelebrationDay(new Date('2027-01-02T05:00:00Z'))).toBe(false);
    expect(isNewYearCelebrationDay(new Date('2027-12-31T12:00:00Z'))).toBe(false);
  });

  it.each(['day', 'night'] as const)('keeps a bounded, repeatable show in %s mode', mode => {
    const run = () => {
      const show = createFireworks(7);
      let busiest = 0;
      for (let frame = 0; frame < 750; frame++) {
        stepFireworks(show, 0.04, mode);
        busiest = Math.max(busiest, show.sparks.length);
      }
      return { show, busiest };
    };
    const first = run();
    const second = run();

    expect(first.busiest).toBeGreaterThan(20);
    expect(first.busiest).toBeLessThanOrEqual(MAX_FIREWORK_SPARKS);
    expect(first.show.sparks.every(spark => Number.isFinite(spark.x + spark.y))).toBe(true);
    expect(second.show).toEqual(first.show);
    // Only daytime bursts leave smoke behind.
    if (mode === 'night') expect(first.show.puffs).toHaveLength(0);
  });

  it('adds the fireworks canvas to the login scenery on a celebration day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-01T15:00:00Z'));
    arrangeLoginController();

    render(<LoginPage onLoginSuccess={vi.fn()} />);

    expect(await screen.findByTestId('login-new-year-fireworks')).toHaveAttribute(
      'aria-hidden',
      'true'
    );
  });

  it('leaves the login scenery untouched on any other day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-02T15:00:00Z'));
    arrangeLoginController();

    render(<LoginPage onLoginSuccess={vi.fn()} />);
    await Promise.resolve();

    expect(screen.getByTestId('login-page')).toBeInTheDocument();
    expect(screen.queryByTestId('login-new-year-fireworks')).not.toBeInTheDocument();
  });
});
