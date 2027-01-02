// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

import { useAuthState } from '@/hooks/useAuthState';
import * as authSession from '@/services/auth/authSession';
import * as authFallback from '@/services/auth/authFallback';
import * as authUseCases from '@/application/auth/authSessionUseCases';
import * as authBroadcastChannel from '@/services/auth/authBroadcastChannel';
import {
  clearSessionScopedClientState,
  reconcileAuthorizedSessionOwner,
} from '@/services/session/sessionScopedStorageService';
import type { AuthChannelMessage } from '@/services/auth/authBroadcastChannel';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { registerPendingAuditFlush } from '@/services/admin/auditPendingEvents';
import { waitForPendingLogout } from '@/services/auth/authLogoutState';

const authChannelListeners = new Set<(message: AuthChannelMessage) => void>();
const emitAuthChannelMessage = (message: AuthChannelMessage) => {
  for (const listener of [...authChannelListeners]) {
    listener(message);
  }
};

vi.mock('@/services/auth/authFallback', () => ({
  hasActiveFirebaseSession: vi.fn(),
}));

vi.mock('@/application/auth/authSessionUseCases', () => ({
  executeRedirectAuthResolution: vi
    .fn()
    .mockResolvedValue({ status: 'success', data: null, issues: [] }),
  executeResolvedCurrentAuthSessionState: vi
    .fn()
    .mockResolvedValue({ status: 'success', data: null, issues: [] }),
}));

vi.mock('@/services/session/sessionScopedStorageService', () => ({
  clearSessionScopedClientState: vi.fn(async (_reason: string, close?: () => Promise<void>) => {
    await close?.();
  }),
  reconcileAuthorizedSessionOwner: vi.fn().mockResolvedValue(undefined),
  resolveSessionOwnerKey: (uid: string | null | undefined) => (uid ? `user:${uid}` : null),
}));

describe('useAuthState cross-tab logout', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(authBroadcastChannel, 'broadcastLogout').mockImplementation(() => {});
    vi.spyOn(authBroadcastChannel, 'broadcastSessionActivity').mockImplementation(() => {});
    vi.spyOn(authBroadcastChannel, 'onAuthChannelMessage').mockImplementation(
      (callback: (message: AuthChannelMessage) => void) => {
        authChannelListeners.add(callback);
        return () => {
          authChannelListeners.delete(callback);
        };
      }
    );
    vi.mocked(clearSessionScopedClientState).mockImplementation(async (_reason, close) => {
      await close?.();
    });
    authChannelListeners.clear();
    window.sessionStorage.clear();
    window.localStorage.clear();
    setSessionGeneration(null);
    vi.mocked(authFallback.hasActiveFirebaseSession).mockReturnValue(false);
    vi.mocked(authSession.onAuthSessionStateChange).mockImplementation(() => () => {});
    vi.mocked(authSession.signOut).mockResolvedValue(undefined);
    vi.mocked(authUseCases.executeRedirectAuthResolution).mockResolvedValue({
      status: 'success',
      data: null,
      issues: [],
    });
    vi.mocked(authUseCases.executeResolvedCurrentAuthSessionState).mockResolvedValue({
      status: 'success',
      data: null,
      issues: [],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not readmit the initial observer echo, but still admits later permission changes', async () => {
    const session = {
      status: 'authorized' as const,
      user: { uid: 'current', email: 'test@hhr.cl', role: 'editor' as const, displayName: 'Test' },
    };
    vi.mocked(authUseCases.executeResolvedCurrentAuthSessionState).mockResolvedValue({
      status: 'success',
      data: session,
      issues: [],
    });
    vi.mocked(reconcileAuthorizedSessionOwner).mockResolvedValue(undefined);
    const { result } = renderHook(() => useAuthState());
    await waitFor(() => expect(result.current.authorizedUser?.uid).toBe('current'));
    let finish!: () => void;
    vi.mocked(reconcileAuthorizedSessionOwner).mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          finish = resolve;
        })
    );
    const emit = vi.mocked(authSession.onAuthSessionStateChange).mock.calls.at(-1)![0];
    await act(async () => {
      await emit({ ...session, user: { ...session.user } });
    });
    expect(result.current.sessionState.status).toBe('authorized');
    expect(result.current.authLoading).toBe(false);
    expect(reconcileAuthorizedSessionOwner).toHaveBeenCalledTimes(1);
    await act(async () => {
      await emit({ ...session, user: { ...session.user, role: 'viewer' } });
    });
    expect(result.current.authorizedUser).toBeNull();
    expect(reconcileAuthorizedSessionOwner).toHaveBeenCalledTimes(2);
    await act(async () => finish());
    expect(result.current.role).toBe('viewer');
    await act(async () => {
      await emit({ status: 'unauthorized', user: null, reason: 'Removed' });
    });
    expect(result.current.authorizedUser).toBeNull();
  });

  it('keeps owner admission pending when the initial observer echoes it, and logout wins', async () => {
    const session = {
      status: 'authorized' as const,
      user: { uid: 'current', email: 'test@hhr.cl', role: 'editor' as const, displayName: 'Test' },
    };
    vi.mocked(authUseCases.executeResolvedCurrentAuthSessionState).mockResolvedValue({
      status: 'success',
      data: session,
      issues: [],
    });
    let finish!: () => void;
    vi.mocked(reconcileAuthorizedSessionOwner).mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          finish = resolve;
        })
    );
    const { result } = renderHook(() => useAuthState());
    await waitFor(() => expect(authSession.onAuthSessionStateChange).toHaveBeenCalled());
    const emit = vi.mocked(authSession.onAuthSessionStateChange).mock.calls.at(-1)![0];
    await act(async () => {
      await emit({ ...session, user: { ...session.user } });
    });
    expect(result.current.authorizedUser).toBeNull();
    expect(result.current.authLoading).toBe(true);
    expect(reconcileAuthorizedSessionOwner).toHaveBeenCalledTimes(1);
    await act(async () => {
      await result.current.handleLogout();
      finish();
    });
    expect(result.current.authorizedUser).toBeNull();
    expect(result.current.sessionState.status).toBe('unauthenticated');
  });

  it('does not expose an authorized user until storage admission completes', async () => {
    let admit!: () => void;
    vi.mocked(reconcileAuthorizedSessionOwner).mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          admit = resolve;
        })
    );
    const { result } = renderHook(() => useAuthState());
    await waitFor(() => expect(result.current.authLoading).toBe(false));
    await act(async () => {
      await vi
        .mocked(authSession.onAuthSessionStateChange)
        .mock.calls.at(-1)![0]({
          status: 'authorized',
          user: { uid: 'new', email: 'test@hhr.cl', role: 'editor', displayName: 'Test' },
        });
    });
    expect(result.current.authorizedUser).toBeNull();
    expect(result.current.authLoading).toBe(true);
    await act(async () => {
      admit();
    });
    expect(result.current.authorizedUser?.uid).toBe('new');
  });

  it('does not resurrect an admission that completes after logout', async () => {
    let admit!: () => void;
    vi.mocked(reconcileAuthorizedSessionOwner).mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          admit = resolve;
        })
    );
    const { result } = renderHook(() => useAuthState());
    await waitFor(() => expect(result.current.authLoading).toBe(false));
    await act(async () => {
      await vi
        .mocked(authSession.onAuthSessionStateChange)
        .mock.calls.at(-1)![0]({
          status: 'authorized',
          user: { uid: 'old', email: 'test@hhr.cl', role: 'editor', displayName: 'Test' },
        });
    });
    await act(async () => {
      await result.current.handleLogout();
      admit();
    });
    expect(result.current.authorizedUser).toBeNull();
    expect(result.current.sessionState.status).toBe('unauthenticated');
  });

  it('does not invalidate a pending admission when storage rejects a stale remote closure', async () => {
    let admit!: () => void;
    vi.mocked(reconcileAuthorizedSessionOwner).mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          admit = resolve;
        })
    );
    // The storage boundary owns the generation decision and deliberately never
    // invokes the closure when the replacement has already been admitted.
    vi.mocked(clearSessionScopedClientState).mockResolvedValue(undefined);
    const { result } = renderHook(() => useAuthState());
    await waitFor(() => expect(result.current.authLoading).toBe(false));
    await act(async () => {
      await vi
        .mocked(authSession.onAuthSessionStateChange)
        .mock.calls.at(-1)![0]({
          status: 'authorized',
          user: { uid: 'new', email: 'test@hhr.cl', role: 'editor', displayName: 'Test' },
        });
      emitAuthChannelMessage?.({
        type: 'LOGOUT',
        reason: 'manual',
        tabId: 'old-tab',
        generation: 'old',
      });
    });
    await act(async () => {
      admit();
    });
    expect(result.current.authorizedUser?.uid).toBe('new');
    expect(authSession.signOut).not.toHaveBeenCalled();
  });

  it('delegates generation decisions while a replacement admission is pending', async () => {
    setSessionGeneration('previous');
    let admit!: () => void;
    vi.mocked(reconcileAuthorizedSessionOwner).mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          admit = resolve;
        })
    );
    const { result } = renderHook(() => useAuthState());
    await waitFor(() => expect(result.current.authLoading).toBe(false));
    await act(async () => {
      await vi
        .mocked(authSession.onAuthSessionStateChange)
        .mock.calls.at(-1)![0]({
          status: 'authorized',
          user: { uid: 'new', email: 'test@hhr.cl', role: 'editor', displayName: 'Test' },
        });
      emitAuthChannelMessage?.({
        type: 'LOGOUT',
        reason: 'manual',
        tabId: 'other-tab',
        generation: 'replacement',
      });
    });
    await act(async () => {
      admit();
    });
    expect(clearSessionScopedClientState).toHaveBeenCalledWith(
      'manual',
      expect.any(Function),
      'replacement'
    );
    expect(authSession.signOut).toHaveBeenCalledTimes(1);
    expect(result.current.authorizedUser).toBeNull();
  });

  it('writes the edits this tab was still grouping before it signs out', async () => {
    const order: string[] = [];
    const unregister = registerPendingAuditFlush(async () => {
      order.push('audit flush');
    });
    vi.mocked(authSession.signOut).mockImplementation(async () => {
      order.push('sign out');
    });
    renderHook(() => useAuthState());

    await act(async () => {
      emitAuthChannelMessage?.({ type: 'LOGOUT', reason: 'manual', tabId: 'other-tab' });
    });

    await waitFor(() => expect(order).toEqual(['audit flush', 'sign out']));
    unregister();
  });

  it('keeps a sign-in in this tab waiting until the received logout has finished', async () => {
    let finishSignOut: () => void = () => undefined;
    vi.mocked(authSession.signOut).mockReturnValue(
      new Promise<void>(resolve => {
        finishSignOut = resolve;
      })
    );
    renderHook(() => useAuthState());
    await act(async () => {
      emitAuthChannelMessage?.({ type: 'LOGOUT', reason: 'manual', tabId: 'other-tab' });
    });
    await waitFor(() => expect(authSession.signOut).toHaveBeenCalledTimes(1));

    let signInMayStart = false;
    const signIn = waitForPendingLogout().then(() => {
      signInMayStart = true;
    });
    await Promise.resolve();
    expect(signInMayStart).toBe(false);

    finishSignOut();
    await signIn;
    expect(signInMayStart).toBe(true);
  });

  it('clears this tab’s persisted auth copy when another tab broadcasts a logout', async () => {
    sessionStorage.setItem('firebase:authUser:demo-key', JSON.stringify({ uid: 'u1' }));
    sessionStorage.setItem('hhr_logged_this_session', 'true');

    const { result } = renderHook(() => useAuthState());

    await act(async () => {
      emitAuthChannelMessage?.({ type: 'LOGOUT', reason: 'manual', tabId: 'other-tab' });
    });

    await waitFor(() => expect(authSession.signOut).toHaveBeenCalledTimes(1));
    expect(result.current.currentUser).toBe(null);
    expect(sessionStorage.getItem('firebase:authUser:demo-key')).toBeNull();
    expect(sessionStorage.getItem('hhr_logged_this_session')).toBeNull();
    expect(clearSessionScopedClientState).toHaveBeenCalledWith(
      'manual',
      expect.any(Function),
      undefined
    );
  });

  it('unmounts an active authorized session synchronously on cross-tab LOGOUT before storage lock resolves', async () => {
    setSessionGeneration('gen-live');
    const session = {
      status: 'authorized' as const,
      user: { uid: 'current', email: 'test@hhr.cl', role: 'editor' as const, displayName: 'Test' },
    };
    vi.mocked(authUseCases.executeResolvedCurrentAuthSessionState).mockResolvedValue({
      status: 'success',
      data: session,
      issues: [],
    });
    const { result } = renderHook(() => useAuthState());
    await waitFor(() => expect(result.current.authorizedUser?.uid).toBe('current'));

    // Simulate Tab A holding the Web Lock while Tab B receives the LOGOUT broadcast.
    let releaseLock!: () => void;
    vi.mocked(clearSessionScopedClientState).mockImplementationOnce(
      async (_reason, close) =>
        new Promise<void>(resolve => {
          releaseLock = () => {
            void Promise.resolve(close?.()).then(resolve);
          };
        })
    );

    expect(authChannelListeners.size).toBeGreaterThan(0);
    act(() => {
      emitAuthChannelMessage({
        type: 'LOGOUT',
        reason: 'manual',
        tabId: 'other-tab',
        generation: 'gen-live',
      });
    });

    // PHI must unmount immediately — without waiting for releaseLock().
    expect(clearSessionScopedClientState).toHaveBeenCalledTimes(1);
    expect(result.current.sessionState.status).toBe('unauthenticated');
    expect(result.current.authorizedUser).toBeNull();
    expect(authSession.signOut).not.toHaveBeenCalled();

    await act(async () => {
      releaseLock();
    });
    await waitFor(() => expect(authSession.signOut).toHaveBeenCalledTimes(1));
  });
});
