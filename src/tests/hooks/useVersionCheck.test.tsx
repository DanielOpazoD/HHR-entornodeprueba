// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockWarn = vi.fn();
const mockReconcileBootstrapRuntime = vi.fn();

vi.mock('@/services/utils/loggerService', () => ({
  logger: {
    child: () => ({
      warn: (...args: unknown[]) => mockWarn(...args),
    }),
  },
}));

vi.mock('@/app-shell/bootstrap/bootstrapAppRuntime', () => ({
  reconcileBootstrapRuntime: (...args: unknown[]) => mockReconcileBootstrapRuntime(...args),
}));

import { VERSION_RELOAD_IDLE_MS, useVersionCheck } from '@/app-shell/bootstrap/useVersionCheck';

describe('useVersionCheck', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockReconcileBootstrapRuntime.mockResolvedValue({ status: 'continue', reason: null });
  });

  afterEach(() => {
    cleanup();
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
      expect(mockReconcileBootstrapRuntime).toHaveBeenCalledOnce();
      editor.remove();
      window.dispatchEvent(new Event('focus'));
      expect(mockReconcileBootstrapRuntime).toHaveBeenCalledTimes(2);
      view.unmount();
      window.dispatchEvent(new Event('online'));
      expect(mockReconcileBootstrapRuntime).toHaveBeenCalledTimes(2);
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
    vi.useFakeTimers();
    mockReconcileBootstrapRuntime.mockResolvedValue({ status: 'continue', reason: null });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  it('waits until nobody has used the tab for a while before checking for a new version', async () => {
    renderHook(() => useVersionCheck());
    await advance(1000);
    expect(mockReconcileBootstrapRuntime).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown'));
    });
    await advance(5 * 60 * 1000);
    await advance(5 * 60 * 1000);
    // Ten minutes after mount the last key is still 9:59 old.
    expect(mockReconcileBootstrapRuntime).toHaveBeenCalledTimes(1);

    await advance(5 * 60 * 1000);
    expect(mockReconcileBootstrapRuntime).toHaveBeenCalledTimes(2);
  });

  it('counts scrolling inside a panel as use, though it does not bubble', async () => {
    renderHook(() => useVersionCheck());
    await advance(1000);
    const panel = document.createElement('div');
    document.body.appendChild(panel);

    act(() => {
      panel.dispatchEvent(new Event('scroll', { bubbles: false }));
    });
    await advance(5 * 60 * 1000);

    expect(mockReconcileBootstrapRuntime).toHaveBeenCalledTimes(1);
    panel.remove();
  });

  it('does not check on focus right after the person used the tab', async () => {
    renderHook(() => useVersionCheck());
    await advance(1000);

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
});
