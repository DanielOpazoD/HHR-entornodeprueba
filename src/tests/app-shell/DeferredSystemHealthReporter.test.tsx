// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DeferredSystemHealthReporter,
  SYSTEM_HEALTH_REPORTING_ENABLE_DELAY_MS,
} from '@/app-shell/runtime/DeferredSystemHealthReporter';

vi.mock('@/hooks/admin/SystemHealthReporterBridge', () => ({
  SystemHealthReporterBridge: ({ enabled = true }: { enabled?: boolean }) => (
    <div data-testid="system-health-reporter" data-enabled={String(enabled)} />
  ),
}));

describe('DeferredSystemHealthReporter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('waits for a reconnect if the network drops during startup', async () => {
    const online = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(true);
    render(<DeferredSystemHealthReporter />);
    online.mockReturnValue(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SYSTEM_HEALTH_REPORTING_ENABLE_DELAY_MS);
      await vi.dynamicImportSettled();
    });
    expect(screen.queryByTestId('system-health-reporter')).not.toBeInTheDocument();
    online.mockReturnValue(true);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await vi.dynamicImportSettled();
    });
    expect(screen.getByTestId('system-health-reporter')).toBeVisible();
  });

  it('defers loading the system health reporter until after startup settles', async () => {
    render(<DeferredSystemHealthReporter />);

    expect(screen.queryByTestId('system-health-reporter')).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SYSTEM_HEALTH_REPORTING_ENABLE_DELAY_MS);
      await vi.dynamicImportSettled();
    });

    expect(screen.getByTestId('system-health-reporter')).toHaveAttribute('data-enabled', 'true');
  });

  it('stays unmounted while enabled is false and loads once post-remote startup is ready', async () => {
    const { rerender } = render(<DeferredSystemHealthReporter enabled={false} />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SYSTEM_HEALTH_REPORTING_ENABLE_DELAY_MS * 2);
      await vi.dynamicImportSettled();
    });
    expect(screen.queryByTestId('system-health-reporter')).not.toBeInTheDocument();

    rerender(<DeferredSystemHealthReporter enabled />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SYSTEM_HEALTH_REPORTING_ENABLE_DELAY_MS);
      await vi.dynamicImportSettled();
    });
    expect(screen.getByTestId('system-health-reporter')).toHaveAttribute('data-enabled', 'true');
  });
});
