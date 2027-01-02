// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthSessionState } from '@/types/authSessionTypes';
import type { AuthUser } from '@/types/authRoleTypes';

const mocks = vi.hoisted(() => ({
  authCallback: null as ((state: AuthSessionState) => void) | null,
  tryReconcileSameSessionOwnerSync: vi.fn(),
  reconcileAuthorizedSessionOwner: vi.fn(),
  clearQueryCache: vi.fn(),
}));

vi.mock('@/services/auth/authFallback', () => ({
  hasActiveFirebaseSession: vi.fn(() => true),
}));

vi.mock('@/application/auth/authSessionUseCases', () => ({
  executeRedirectAuthResolution: vi.fn().mockResolvedValue({ status: 'success', data: null }),
  executeResolvedCurrentAuthSessionState: vi
    .fn()
    .mockResolvedValue({ status: 'success', data: null }),
}));

vi.mock('@/services/session/sessionScopedStorageService', () => ({
  clearSessionScopedClientState: vi.fn().mockResolvedValue(undefined),
  reconcileAuthorizedSessionOwner: mocks.reconcileAuthorizedSessionOwner,
  tryReconcileSameSessionOwnerSync: mocks.tryReconcileSameSessionOwnerSync,
  resolveSessionOwnerKey: (uid: string | null | undefined) => (uid ? `user:${uid}` : null),
}));

vi.mock('@/config/queryCacheClearRegistry', () => ({
  clearQueryCache: mocks.clearQueryCache,
}));

vi.mock('@/hooks/useSessionPermissionGuard', () => ({
  useSessionPermissionGuard: vi.fn(),
}));

vi.mock('@/hooks/useNursingSessionMonitor', () => ({
  useNursingSessionMonitor: vi.fn(),
}));

vi.mock('@/hooks/useAuditConnectionTracker', () => ({
  useAuditConnectionTracker: vi.fn(),
}));

vi.mock('@/hooks/useNursingHandoffLogout', () => ({
  useNursingHandoffLogout: (_user: unknown, close: () => Promise<void>) => ({
    handleLogout: close,
    logoutPrompt: null,
  }),
}));

import { useAuthState } from '@/hooks/useAuthState';
import * as authSession from '@/services/auth/authSession';

const makeUser = (uid: string): AuthUser => ({
  uid,
  email: `${uid}@hhr.cl`,
  role: 'admin',
  displayName: uid,
});

describe('useAuthState – synchronous same-owner admission fast-path', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authCallback = null;
    mocks.reconcileAuthorizedSessionOwner.mockResolvedValue(undefined);
    vi.mocked(authSession.onAuthSessionStateChange).mockImplementation(cb => {
      mocks.authCallback = cb;
      return () => {};
    });
    vi.mocked(authSession.signOut).mockResolvedValue(undefined);
  });

  it('commits authorized synchronously for the same owner without invoking async reconciliation', async () => {
    mocks.tryReconcileSameSessionOwnerSync.mockReturnValue(true);

    const { result } = renderHook(() => useAuthState());
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.authCallback).toBeTypeOf('function');

    act(() => {
      mocks.authCallback?.({ status: 'authorized', user: makeUser('same-1') });
    });

    expect(result.current.sessionState.status).toBe('authorized');
    expect(result.current.currentUser?.uid).toBe('same-1');
    expect(mocks.tryReconcileSameSessionOwnerSync).toHaveBeenCalledWith('user:same-1', 'admin');
    expect(mocks.reconcileAuthorizedSessionOwner).not.toHaveBeenCalled();
    expect(mocks.clearQueryCache).not.toHaveBeenCalled();
  });

  it('falls back to async reconciliation and clears query cache when the admitted owner changes', async () => {
    mocks.tryReconcileSameSessionOwnerSync.mockReturnValue(true);

    const { result } = renderHook(() => useAuthState());
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.authCallback).toBeTypeOf('function');

    act(() => {
      mocks.authCallback?.({ status: 'authorized', user: makeUser('user-a') });
    });
    expect(result.current.currentUser?.uid).toBe('user-a');

    // Different owner must NEVER bypass async reconciliation or skip clearQueryCache.
    await act(async () => {
      mocks.authCallback?.({ status: 'authorized', user: makeUser('user-b') });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.reconcileAuthorizedSessionOwner).toHaveBeenCalledWith('user:user-b', 'admin');
    expect(mocks.clearQueryCache).toHaveBeenCalledTimes(1);
    expect(result.current.currentUser?.uid).toBe('user-b');
  });
});
