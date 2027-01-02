// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultAuditPort } from '@/application/ports/auditPort';
import { createHandleLogout } from '@/hooks/useAuthStateSessionSupport';
import * as authBroadcastChannel from '@/services/auth/authBroadcastChannel';
import {
  readCachedUserAvatarProfile,
  writeCachedUserAvatarProfile,
} from '@/services/user-profile/userAvatarProfileCache';

vi.mock('@/services/session/sessionScopedStorageService', () => ({
  clearSessionScopedClientState: vi.fn(async (_reason: string, close?: () => Promise<void>) => {
    await close?.();
  }),
  resolveSessionOwnerKey: (uid: string | null | undefined) => (uid ? `user:${uid}` : null),
}));

describe('createHandleLogout avatar cache cleanup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(defaultAuditPort, 'logUserLogout').mockResolvedValue(undefined);
    vi.spyOn(authBroadcastChannel, 'broadcastLogout').mockImplementation(() => {});
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('clears cached avatar profiles synchronously during logout', async () => {
    writeCachedUserAvatarProfile(
      {
        uid: 'u1',
        email: 'doctor@hospital.cl',
        photoURL: 'https://storage.test/avatar.png',
        storagePath: 'user-avatars/u1/avatar',
        updatedAt: '2026-05-30T12:00:00.000Z',
      },
      'u1'
    );

    const signOut = vi.fn().mockResolvedValue(undefined);
    const setSessionState = vi.fn();
    const handleLogout = createHandleLogout(
      {
        uid: 'u1',
        email: 'doctor@hospital.cl',
        displayName: 'Doctor',
        role: 'admin',
      },
      signOut,
      setSessionState
    );

    await handleLogout('manual');

    expect(readCachedUserAvatarProfile('u1')).toBeNull();
    expect(signOut).toHaveBeenCalled();
    expect(setSessionState).toHaveBeenCalledWith({ status: 'unauthenticated', user: null });
  });

  it('returns the URL to the login route so refreshes keep the login surface', async () => {
    window.history.replaceState({}, '', '/census?date=2026-07-23');

    const handleLogout = createHandleLogout(
      {
        uid: 'u1',
        email: 'doctor@hospital.cl',
        displayName: 'Doctor',
        role: 'admin',
      },
      vi.fn().mockResolvedValue(undefined),
      vi.fn()
    );

    await handleLogout('manual');

    expect(window.location.pathname).toBe('/');
    expect(window.location.search).toBe('');
  });
});
