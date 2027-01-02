import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from 'firebase/auth';
import { defaultAuthRuntime } from '@/services/firebase-runtime/authRuntime';
import {
  resolveCurrentUserAuthHeaders,
  resolveCurrentUserBearerToken,
} from '@/services/auth/authRequestHeaders';

describe('authRequestHeaders', () => {
  let getCurrentUserSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    getCurrentUserSpy = vi.spyOn(defaultAuthRuntime, 'getCurrentUser');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns null when there is no authenticated user', async () => {
    getCurrentUserSpy.mockReturnValue(null);

    await expect(resolveCurrentUserBearerToken()).resolves.toBeNull();
    await expect(resolveCurrentUserAuthHeaders()).resolves.toEqual({});
  });

  it('returns null for anonymous users', async () => {
    getCurrentUserSpy.mockReturnValue({
      isAnonymous: true,
    } as unknown as User);

    await expect(resolveCurrentUserBearerToken()).resolves.toBeNull();
  });

  it('builds bearer headers for authenticated users', async () => {
    const getIdToken = vi.fn().mockResolvedValue('firebase-token-123');
    getCurrentUserSpy.mockReturnValue({
      isAnonymous: false,
      getIdToken,
    } as unknown as User);

    await expect(resolveCurrentUserBearerToken()).resolves.toBe('firebase-token-123');
    await expect(resolveCurrentUserAuthHeaders()).resolves.toEqual({
      Authorization: 'Bearer firebase-token-123',
    });
    expect(getIdToken).toHaveBeenCalledTimes(2);
  });

  it('supports an injected auth runtime seam', async () => {
    const getIdToken = vi.fn().mockResolvedValue('injected-token');

    await expect(
      resolveCurrentUserBearerToken({
        authRuntime: {
          ready: Promise.resolve(),
          auth: {} as never,
          getCurrentUser: () =>
            ({
              isAnonymous: false,
              getIdToken,
            }) as never,
        },
      })
    ).resolves.toBe('injected-token');
  });
});
