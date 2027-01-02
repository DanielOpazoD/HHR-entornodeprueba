// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockReconcileBootstrapRuntime = vi.fn();

vi.mock('@/app-shell/bootstrap/bootstrapAppRuntime', () => ({
  reconcileBootstrapRuntime: (...args: unknown[]) => mockReconcileBootstrapRuntime(...args),
}));

import { VERSION_RELOAD_IDLE_MS, useVersionCheck } from '@/app-shell/bootstrap/useVersionCheck';
import { versionCheckLogger } from '@/hooks/hookLoggers';
import {
  clearAvailableBuildUpdate,
  getAvailableBuildUpdate,
  publishAvailableBuildUpdate,
} from '@/shared/runtime/appBuildUpdateSignal';

describe('useVersionCheck', () => {
  let mockWarn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockWarn = vi.spyOn(versionCheckLogger, 'warn').mockImplementation(() => {});
    clearAvailableBuildUpdate();
    vi.useFakeTimers();
    mockReconcileBootstrapRuntime.mockResolvedValue({ status: 'continue', reason: null });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('runs bootstrap reconciliation once after mount', async () => {
    renderHook(() => useVersionCheck());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(mockReconcileBootstrapRuntime).toHaveBeenCalledTimes(1);
    expect(mockWarn).not.toHaveBeenCalled();
  });

  it('re-checks on an interval during long-lived sessions', async () => {
    renderHook(() => useVersionCheck());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    });

    expect(mockReconcileBootstrapRuntime).toHaveBeenCalledTimes(2);
  });

  it('skips all version checks while the tab is hidden', async () => {
    const visibilitySpy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      renderHook(() => useVersionCheck());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
        await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
      });
      window.dispatchEvent(new Event('focus'));
      expect(mockReconcileBootstrapRuntime).not.toHaveBeenCalled();
      visibilitySpy.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(mockReconcileBootstrapRuntime).toHaveBeenCalledOnce();
    } finally {
      visibilitySpy.mockRestore();
    }
  });

  it('waits for connectivity and protects unsaved work even if a check is already in flight', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const editor = document.createElement('div');
    document.body.append(editor);
    try {
      const view = renderHook(() => useVersionCheck());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(mockReconcileBootstrapRuntime).not.toHaveBeenCalled();
      online.mockReturnValue(true);
      window.dispatchEvent(new Event('online'));
      expect(mockReconcileBootstrapRuntime).toHaveBeenCalledOnce();
      const { canReloadForNewVersion } = mockReconcileBootstrapRuntime.mock.calls[0]![0];
      expect(canReloadForNewVersion()).toBe(true);
      editor.dataset.unsavedChanges = 'true';
      expect(canReloadForNewVersion()).toBe(false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(VERSION_RELOAD_IDLE_MS);
      });
      // Periodic detection still runs so the non-blocking banner can appear, while auto-reload remains blocked.
      expect(mockReconcileBootstrapRuntime.mock.calls.at(-1)?.[0].canReloadForNewVersion()).toBe(
        false
      );
      editor.remove();
      const callsBeforeFocus = mockReconcileBootstrapRuntime.mock.calls.length;
      window.dispatchEvent(new Event('focus'));
      expect(mockReconcileBootstrapRuntime).toHaveBeenCalledTimes(callsBeforeFocus + 1);
      expect(mockReconcileBootstrapRuntime.mock.calls.at(-1)?.[0].canReloadForNewVersion()).toBe(
        true
      );
      view.unmount();
      window.dispatchEvent(new Event('online'));
      expect(mockReconcileBootstrapRuntime).toHaveBeenCalledTimes(callsBeforeFocus + 1);
    } finally {
      editor.remove();
      online.mockRestore();
    }
  });

  it('re-checks when the window regains focus', async () => {
    renderHook(() => useVersionCheck());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });

    expect(mockReconcileBootstrapRuntime).toHaveBeenCalledTimes(2);
  });

  it('reuses a recent confirmed version on startup and on return', async () => {
    renderHook(() => useVersionCheck());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(mockReconcileBootstrapRuntime).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        canReloadForNewVersion: expect.any(Function),
        minRevalidateIntervalMs: 30_000,
      })
    );

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    const secondCallOptions = mockReconcileBootstrapRuntime.mock.calls[1]?.[0] as Record<
      string,
      unknown
    >;
    expect(secondCallOptions).toBeDefined();
    expect(secondCallOptions.minRevalidateIntervalMs).toBe(30000);
  });

  it('keeps one live subscription after StrictMode setup-cleanup-setup and cleans up on unmount', async () => {
    const view = renderHook(() => useVersionCheck(), { wrapper: StrictMode });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(mockReconcileBootstrapRuntime).toHaveBeenCalledTimes(1);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(mockReconcileBootstrapRuntime).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    });
    expect(mockReconcileBootstrapRuntime).toHaveBeenCalledTimes(3);
    const { canReloadForNewVersion } = mockReconcileBootstrapRuntime.mock.calls.at(-1)?.[0] as {
      canReloadForNewVersion: () => boolean;
    };
    expect(canReloadForNewVersion()).toBe(true);
    view.unmount();
    expect(canReloadForNewVersion()).toBe(false);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    });
    expect(mockReconcileBootstrapRuntime).toHaveBeenCalledTimes(3);
  });
});

describe('useVersionCheck while the census is in use', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(versionCheckLogger, 'warn').mockImplementation(() => {});
    clearAvailableBuildUpdate();
    vi.useFakeTimers();
    mockReconcileBootstrapRuntime.mockResolvedValue({ status: 'continue', reason: null });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  it('keeps probing for the update banner while active, but blocks auto-reload until idle', async () => {
    const canReloadSnapshots: boolean[] = [];
    mockReconcileBootstrapRuntime.mockImplementation(
      async (options?: { canReloadForNewVersion?: () => boolean }) => {
        canReloadSnapshots.push(Boolean(options?.canReloadForNewVersion?.()));
        return { status: 'continue', reason: null };
      }
    );

    renderHook(() => useVersionCheck());
    await advance(1000);
    expect(canReloadSnapshots).toEqual([true]);

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown'));
    });
    await advance(5 * 60 * 1000);
    await advance(5 * 60 * 1000);
    // At 5m and 10m after mount the last key is 4:59 and 9:59 old respectively.
    expect(canReloadSnapshots).toEqual([true, false, false]);

    await advance(5 * 60 * 1000);
    expect(canReloadSnapshots).toEqual([true, false, false, true]);
  });

  it('counts scrolling inside a panel as use, preventing auto-reload though it does not bubble', async () => {
    renderHook(() => useVersionCheck());
    await advance(1000);
    const panel = document.createElement('div');
    document.body.appendChild(panel);

    act(() => {
      panel.dispatchEvent(new Event('scroll', { bubbles: false }));
    });
    await advance(5 * 60 * 1000);

    expect(mockReconcileBootstrapRuntime).toHaveBeenCalledTimes(2);
    expect(mockReconcileBootstrapRuntime.mock.calls[1]![0].canReloadForNewVersion()).toBe(false);
    panel.remove();
  });

  it('skips redundant focus checks once an update banner is already signaled for an active user', async () => {
    renderHook(() => useVersionCheck());
    await advance(1000);
    publishAvailableBuildUpdate({
      localVersion: 'deploy-001',
      serverVersion: 'deploy-002',
      buildDate: '2026-12-30T00:00:00.000Z',
      reason: 'new-version',
    });

    act(() => {
      window.dispatchEvent(new MouseEvent('mousedown'));
      window.dispatchEvent(new Event('focus'));
    });

    expect(mockReconcileBootstrapRuntime).toHaveBeenCalledTimes(1);
  });

  it('gives the new version to a person who comes back after being away', async () => {
    renderHook(() => useVersionCheck());
    await advance(1000);
    act(() => {
      window.dispatchEvent(new MouseEvent('mousemove'));
    });
    await advance(VERSION_RELOAD_IDLE_MS + 30_000);
    const before = mockReconcileBootstrapRuntime.mock.calls.length;

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });

    expect(mockReconcileBootstrapRuntime).toHaveBeenCalledTimes(before + 1);
    expect(mockReconcileBootstrapRuntime.mock.calls.at(-1)?.[0].canReloadForNewVersion()).toBe(
      true
    );
  });

  it.each(['mousedown', 'input'])(
    'defers a reload if %s occurs while waiting for the version',
    async event => {
      renderHook(() => useVersionCheck());
      await advance(1000);
      const [options] = mockReconcileBootstrapRuntime.mock.calls[0] as [
        { canReloadForNewVersion: () => boolean },
      ];
      expect(options.canReloadForNewVersion()).toBe(true);

      act(() => {
        window.dispatchEvent(new Event(event));
      });

      expect(options.canReloadForNewVersion()).toBe(false);
    }
  );

  it('surfaces chunk-load update signal and probes version.json on vite:preloadError', async () => {
    renderHook(() => useVersionCheck());
    await advance(1000);
    expect(mockReconcileBootstrapRuntime).toHaveBeenCalledTimes(1);

    await act(async () => {
      window.dispatchEvent(new Event('vite:preloadError'));
    });

    expect(getAvailableBuildUpdate()).toMatchObject({ reason: 'chunk-load-error' });
    expect(mockReconcileBootstrapRuntime).toHaveBeenCalledTimes(2);
    expect(mockReconcileBootstrapRuntime.mock.calls[1]![0].canReloadForNewVersion()).toBe(false);
  });
});
