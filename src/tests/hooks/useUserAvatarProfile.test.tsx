// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';

import { useUserAvatarProfile } from '@/hooks/useUserAvatarProfile';
import { writeCachedUserAvatarProfile } from '@/services/user-profile/userAvatarProfileService';

const { getProfileMock } = vi.hoisted(() => ({
  getProfileMock: vi.fn(),
}));

vi.mock('@/services/user-profile/userAvatarProfileService', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@/services/user-profile/userAvatarProfileService')>();
  return {
    ...actual,
    userAvatarProfileService: {
      getProfile: getProfileMock,
      uploadAvatar: vi.fn(),
      removeAvatar: vi.fn(),
    },
  };
});

describe('useUserAvatarProfile', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    getProfileMock.mockResolvedValue(null);
  });

  it('hydrates the first render from the cached in-app avatar profile for the current user', () => {
    writeCachedUserAvatarProfile(
      {
        uid: 'user-1',
        email: 'doctor@hospital.cl',
        photoURL: 'https://storage.test/cached-avatar.png',
        storagePath: 'user-avatars/user-1/avatar',
        updatedAt: '2026-05-30T12:00:00.000Z',
      },
      'user-1'
    );

    const { result } = renderHook(() =>
      useUserAvatarProfile({
        uid: 'user-1',
        email: 'doctor@hospital.cl',
        displayName: 'Doctor',
      } as never)
    );

    expect(result.current.profile?.photoURL).toBe('https://storage.test/cached-avatar.png');
    expect(result.current.isLoading).toBe(true);
  });

  it('skips remote profile fetch while disabled (bootstrap chrome)', async () => {
    renderHook(() =>
      useUserAvatarProfile(
        {
          uid: 'user-1',
          email: 'doctor@hospital.cl',
          displayName: 'Doctor',
        } as never,
        { enabled: false }
      )
    );

    await act(async () => undefined);
    expect(getProfileMock).not.toHaveBeenCalled();
  });

  it('ignores stale profile responses after the active user changes', async () => {
    const resolvers: Array<(profile: unknown) => void> = [];
    getProfileMock.mockImplementation(
      () =>
        new Promise(resolve => {
          resolvers.push(resolve);
        })
    );

    const { result, rerender } = renderHook(
      ({ uid }) =>
        useUserAvatarProfile({
          uid,
          email: `${uid}@hospital.cl`,
          displayName: uid,
        } as never),
      {
        initialProps: { uid: 'user-1' },
      }
    );

    await waitFor(() => expect(resolvers).toHaveLength(1));

    rerender({ uid: 'user-2' });

    await waitFor(() => expect(resolvers).toHaveLength(2));

    await act(async () => {
      resolvers[0]?.({
        uid: 'user-1',
        email: 'user-1@hospital.cl',
        photoURL: 'https://storage.test/stale-avatar.png',
        storagePath: 'user-avatars/user-1/avatar',
        updatedAt: '2026-05-30T12:00:00.000Z',
      });
    });

    expect(result.current.profile?.uid).not.toBe('user-1');

    await act(async () => {
      resolvers[1]?.({
        uid: 'user-2',
        email: 'user-2@hospital.cl',
        photoURL: 'https://storage.test/current-avatar.png',
        storagePath: 'user-avatars/user-2/avatar',
        updatedAt: '2026-05-30T12:00:00.000Z',
      });
    });

    expect(result.current.profile?.uid).toBe('user-2');
  });
});
