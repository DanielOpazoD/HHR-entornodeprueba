// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useSyslabAccess } from '@/features/laboratory/hooks/useSyslabAccess';
import {
  openSyslabLoginWindow,
  requestSyslabExtensionStatus,
} from '@/features/laboratory/services/syslabExtensionBridge';

vi.mock('@/features/laboratory/services/syslabService', () => ({
  usesRemoteSyslab: vi.fn(() => false),
  checkSyslabConnection: vi.fn(),
}));
import {
  usesRemoteSyslab,
  checkSyslabConnection,
} from '@/features/laboratory/services/syslabService';

vi.mock('@/features/laboratory/services/syslabExtensionBridge', () => ({
  requestSyslabExtensionStatus: vi.fn(),
  openSyslabLoginWindow: vi.fn(),
}));

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(res => {
    resolve = res;
  });
  return { promise, resolve };
};

describe('useSyslabAccess', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(usesRemoteSyslab).mockReturnValue(false);
    vi.mocked(requestSyslabExtensionStatus).mockResolvedValue({
      bridgeAvailable: true,
      connected: false,
      loginRequired: true,
      message: 'Syslab requiere iniciar sesión.',
    });
    vi.mocked(openSyslabLoginWindow).mockResolvedValue({
      bridgeAvailable: true,
      opened: true,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('opens the viewer using remote health without requesting an extension login', async () => {
    vi.mocked(usesRemoteSyslab).mockReturnValue(true);
    vi.mocked(checkSyslabConnection).mockResolvedValue({ available: true, message: 'Conectado' });
    const { result } = renderHook(() => useSyslabAccess(true));
    await waitFor(() => expect(result.current.state).toBe('connected'));
    await act(async () => result.current.openLogin());
    expect(requestSyslabExtensionStatus).not.toHaveBeenCalled();
    expect(openSyslabLoginWindow).not.toHaveBeenCalled();
  });

  it('opens the extension form and follows the session until it is connected', async () => {
    const { result } = renderHook(() => useSyslabAccess(true));

    await waitFor(() => expect(result.current.state).toBe('login-required'));
    await act(async () => result.current.openLogin());

    expect(openSyslabLoginWindow).toHaveBeenCalledTimes(1);
    expect(result.current.isAwaitingLogin).toBe(true);
    expect(result.current.message).toContain('ventana de la extensión');

    vi.mocked(requestSyslabExtensionStatus).mockResolvedValue({
      bridgeAvailable: true,
      connected: true,
      loginRequired: false,
      message: 'Sesión de Syslab activa.',
    });
    await act(async () => result.current.refresh());

    expect(result.current.state).toBe('connected');
    expect(result.current.isAwaitingLogin).toBe(false);
  });

  it('stops following the session when the extension bridge becomes unavailable', async () => {
    const { result } = renderHook(() => useSyslabAccess(true));

    await waitFor(() => expect(result.current.state).toBe('login-required'));
    await act(async () => result.current.openLogin());
    expect(result.current.isAwaitingLogin).toBe(true);

    vi.mocked(requestSyslabExtensionStatus).mockResolvedValue({
      bridgeAvailable: false,
      connected: false,
      loginRequired: false,
      message: 'La extensión no está disponible.',
    });
    await act(async () => result.current.refresh());

    expect(result.current.state).toBe('unavailable');
    expect(result.current.isAwaitingLogin).toBe(false);
  });

  it('stops following a login attempt that can no longer continue', async () => {
    const { result } = renderHook(() => useSyslabAccess(true));

    await waitFor(() => expect(result.current.state).toBe('login-required'));
    await act(async () => result.current.openLogin());

    vi.mocked(requestSyslabExtensionStatus).mockResolvedValue({
      bridgeAvailable: true,
      connected: false,
      loginRequired: false,
      message: 'Syslab no está disponible.',
    });
    await act(async () => result.current.refresh());

    expect(result.current.state).toBe('unavailable');
    expect(result.current.isAwaitingLogin).toBe(false);
  });
  it('coalesces manual refresh and polling while a status request is pending', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useSyslabAccess(true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await result.current.openLogin();
    });
    const pending = deferred<Awaited<ReturnType<typeof requestSyslabExtensionStatus>>>();
    vi.mocked(requestSyslabExtensionStatus).mockReturnValueOnce(pending.promise);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    act(() => {
      void result.current.refresh();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(requestSyslabExtensionStatus).toHaveBeenCalledTimes(2);
    await act(async () => {
      pending.resolve({
        bridgeAvailable: true,
        connected: true,
        loginRequired: false,
        message: 'Sesión vigente',
      });
    });
    expect(result.current.state).toBe('connected');
    expect(result.current.isAwaitingLogin).toBe(false);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(requestSyslabExtensionStatus).toHaveBeenCalledTimes(2);
  });

  it('ignores an old status after the panel is closed and reopened', async () => {
    vi.useFakeTimers();
    const pending = deferred<Awaited<ReturnType<typeof requestSyslabExtensionStatus>>>();
    vi.mocked(requestSyslabExtensionStatus).mockReturnValueOnce(pending.promise);
    const { result, rerender } = renderHook(({ open }) => useSyslabAccess(open), {
      initialProps: { open: true },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    rerender({ open: false });
    rerender({ open: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.state).toBe('login-required');
    await act(async () => {
      pending.resolve({
        bridgeAvailable: true,
        connected: true,
        loginRequired: false,
        message: 'Sesión antigua',
      });
    });
    expect(result.current.state).toBe('login-required');
    expect(result.current.message).not.toBe('Sesión antigua');
  });

  it('does not start polling when a login-window response arrives after closing', async () => {
    vi.useFakeTimers();
    const pending = deferred<Awaited<ReturnType<typeof openSyslabLoginWindow>>>();
    vi.mocked(openSyslabLoginWindow).mockReturnValueOnce(pending.promise);
    const { result, rerender } = renderHook(({ open }) => useSyslabAccess(open), {
      initialProps: { open: true },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    act(() => {
      void result.current.openLogin();
    });
    rerender({ open: false });
    await act(async () => {
      pending.resolve({ bridgeAvailable: true, opened: true });
    });
    expect(result.current.isAwaitingLogin).toBe(false);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(requestSyslabExtensionStatus).toHaveBeenCalledTimes(1);
  });
  it('allows refresh after a failed request and stays idle while closed', async () => {
    vi.useFakeTimers();
    vi.mocked(requestSyslabExtensionStatus).mockRejectedValueOnce(new Error('bridge failed'));
    const { result, rerender } = renderHook(({ open }) => useSyslabAccess(open), {
      initialProps: { open: true },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.state).toBe('unavailable');
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.state).toBe('login-required');
    rerender({ open: false });
    await act(async () => {
      await result.current.refresh();
      await result.current.openLogin();
    });
    expect(requestSyslabExtensionStatus).toHaveBeenCalledTimes(2);
    expect(openSyslabLoginWindow).not.toHaveBeenCalled();
  });

  it('does not open duplicate login windows and recovers after an opening failure', async () => {
    vi.useFakeTimers();
    const pending = deferred<Awaited<ReturnType<typeof openSyslabLoginWindow>>>();
    vi.mocked(openSyslabLoginWindow).mockReturnValueOnce(pending.promise);
    const { result } = renderHook(() => useSyslabAccess(true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    act(() => {
      void result.current.openLogin();
      void result.current.openLogin();
    });
    expect(openSyslabLoginWindow).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve({ bridgeAvailable: false, opened: false });
    });
    expect(result.current.isOpening).toBe(false);
    vi.mocked(openSyslabLoginWindow).mockRejectedValueOnce(new Error('opening failed'));
    await act(async () => {
      await result.current.openLogin();
    });
    expect(result.current.isOpening).toBe(false);
    expect(result.current.isAwaitingLogin).toBe(false);
    await act(async () => {
      await result.current.openLogin();
    });
    expect(result.current.isAwaitingLogin).toBe(true);
  });
  it('pauses login polling while hidden and checks immediately when visible again', async () => {
    vi.useFakeTimers();
    let visibility: DocumentVisibilityState = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    const { result } = renderHook(() => useSyslabAccess(true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await result.current.openLogin();
    });
    visibility = 'hidden';
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(requestSyslabExtensionStatus).toHaveBeenCalledTimes(1);
    vi.mocked(requestSyslabExtensionStatus).mockResolvedValue({
      bridgeAvailable: true,
      connected: true,
      loginRequired: false,
      message: 'Sesión vigente',
    });
    visibility = 'visible';
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(requestSyslabExtensionStatus).toHaveBeenCalledTimes(2);
    expect(result.current.state).toBe('connected');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(requestSyslabExtensionStatus).toHaveBeenCalledTimes(2);
  });

  it.each(['close', 'unmount'] as const)(
    'does not resume hidden login polling after %s',
    async finish => {
      vi.useFakeTimers();
      let visibility: DocumentVisibilityState = 'hidden';
      vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
      const { result, rerender, unmount } = renderHook(({ open }) => useSyslabAccess(open), {
        initialProps: { open: true },
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        await result.current.openLogin();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(requestSyslabExtensionStatus).toHaveBeenCalledTimes(1);
      if (finish === 'close') rerender({ open: false });
      else unmount();
      visibility = 'visible';
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(4_000);
      });
      expect(requestSyslabExtensionStatus).toHaveBeenCalledTimes(1);
    }
  );
});
