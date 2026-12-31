// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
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

  it('launches only where the cropped panel leaves sky to climb into', () => {
    const fly = (top: number) => {
      const show = createFireworks(7);
      show.view = { left: 0, right: 418, top };
      const rockets = [];
      for (let frame = 0; frame < 250; frame++) {
        stepFireworks(show, 0.04, 'night');
        rockets.push(...show.rockets);
      }
      return { show, rockets };
    };

    // A phone in landscape shows a thin strip that starts just above the skyline.
    const noSky = fly(82);
    expect(noSky.rockets).toHaveLength(0);
    expect(noSky.show.sparks).toHaveLength(0);

    const someSky = fly(55);
    expect(someSky.rockets.length).toBeGreaterThan(0);
    expect(someSky.rockets.every(rocket => rocket.vy < 0 && rocket.burstY >= 67)).toBe(true);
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

  it('ends the show when the hospital date changes while the login stays open', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date('2027-01-02T04:58:30Z'));
    arrangeLoginController();

    render(<LoginPage onLoginSuccess={vi.fn()} />);
    expect(await screen.findByTestId('login-new-year-fireworks')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(120_000);
    });
    expect(screen.queryByTestId('login-new-year-fireworks')).not.toBeInTheDocument();
  });

  it('starts the show when the tab comes back on a celebration day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-31T04:00:00Z'));
    arrangeLoginController();

    render(<LoginPage onLoginSuccess={vi.fn()} />);
    expect(screen.queryByTestId('login-new-year-fireworks')).not.toBeInTheDocument();

    vi.setSystemTime(new Date('2026-12-31T05:30:00Z'));
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(await screen.findByTestId('login-new-year-fireworks')).toBeInTheDocument();
  });
});
