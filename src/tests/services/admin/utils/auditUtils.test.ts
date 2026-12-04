// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { User } from 'firebase/auth';
import {
  getCurrentUserEmail,
  getCurrentUserUid,
  getCachedIpAddress,
  fetchAndCacheIpAddress,
} from '@/services/admin/utils/auditUtils';

const authRuntimeMocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
}));

const loggerMocks = vi.hoisted(() => ({
  warn: vi.fn(),
}));

vi.mock('@/services/firebase-runtime/authRuntime', () => ({
  defaultAuthRuntime: authRuntimeMocks,
}));

vi.mock('@/services/admin/adminLoggers', () => ({
  auditUtilsLogger: loggerMocks,
}));

// Mock fetch
global.fetch = vi.fn();

const defaultLocalStorage = globalThis.localStorage;
const defaultSessionStorage = globalThis.sessionStorage;

describe('auditUtils', () => {
  const setCurrentUser = (user: Partial<User> | null) => {
    authRuntimeMocks.getCurrentUser.mockReturnValue(user as User | null);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.stubGlobal('localStorage', defaultLocalStorage);
    vi.stubGlobal('sessionStorage', defaultSessionStorage);
  });

  describe('getCurrentUserEmail', () => {
    it('should return user email when available', () => {
      setCurrentUser({ email: 'test@example.com' });

      expect(getCurrentUserEmail()).toBe('test@example.com');
    });

    it('should cache email in localStorage', () => {
      setCurrentUser({ email: 'cached@example.com' });

      getCurrentUserEmail();
      expect(localStorage.getItem('hhr_audit_user_email_cache')).toBe('cached@example.com');
    });

    it('should return cached email if no current user', () => {
      localStorage.setItem('hhr_audit_user_email_cache', 'cached@test.com');
      setCurrentUser({ email: null });

      expect(getCurrentUserEmail()).toBe('cached@test.com');
    });

    it('should return displayName if no email', () => {
      setCurrentUser({ email: null, displayName: 'Test User' });

      expect(getCurrentUserEmail()).toBe('Test User');
    });

    it('should resolve browser-independent identity when localStorage is unavailable', () => {
      vi.stubGlobal('localStorage', undefined);
      setCurrentUser({ email: null, displayName: 'Conflict Worker', uid: 'worker-uid' });

      expect(getCurrentUserEmail()).toBe('Conflict Worker');
      expect(loggerMocks.warn).not.toHaveBeenCalled();
    });

    it('should still return user email when localStorage throws QuotaExceededError', () => {
      vi.stubGlobal('localStorage', {
        getItem: vi.fn(() => {
          throw new DOMException('Blocked', 'SecurityError');
        }),
        setItem: vi.fn(() => {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }),
      });
      setCurrentUser({ email: 'nurse@hospital.cl' });

      expect(getCurrentUserEmail()).toBe('nurse@hospital.cl');
      expect(loggerMocks.warn).not.toHaveBeenCalled();
    });

    it('should return uid as last resort', () => {
      setCurrentUser({ email: null, displayName: null, uid: 'user123' });

      expect(getCurrentUserEmail()).toBe('user123');
    });

    it('should return anonymous_user if no info available', () => {
      setCurrentUser(null);

      expect(getCurrentUserEmail()).toBe('anonymous_user');
    });

    it('should return system_context on error', () => {
      authRuntimeMocks.getCurrentUser.mockImplementation(() => {
        throw new Error('Auth error');
      });

      expect(getCurrentUserEmail()).toBe('system_context');
      expect(loggerMocks.warn).toHaveBeenCalledWith(
        'Failed to resolve current user info',
        expect.any(Error)
      );
    });
  });

  describe('getCurrentUserUid', () => {
    it('should return UID', () => {
      setCurrentUser({ uid: 'uid123' });

      expect(getCurrentUserUid()).toBe('uid123');
    });

    it('should return undefined on error', () => {
      authRuntimeMocks.getCurrentUser.mockImplementation(() => {
        throw new Error('Error');
      });

      expect(getCurrentUserUid()).toBeUndefined();
    });
  });

  describe('getCachedIpAddress', () => {
    it('should return cached IP', () => {
      sessionStorage.setItem('hhr_audit_user_ip', '192.168.1.1');
      expect(getCachedIpAddress()).toBe('192.168.1.1');
    });

    it('should return undefined if not cached', () => {
      expect(getCachedIpAddress()).toBeUndefined();
    });

    it('should return undefined when sessionStorage is unavailable or throws', () => {
      vi.stubGlobal('sessionStorage', {
        getItem: vi.fn(() => {
          throw new DOMException('Blocked', 'SecurityError');
        }),
      });
      expect(getCachedIpAddress()).toBeUndefined();

      vi.stubGlobal('sessionStorage', undefined);
      expect(getCachedIpAddress()).toBeUndefined();
    });
  });

  describe('fetchAndCacheIpAddress', () => {
    it('should fetch and cache IP', async () => {
      vi.mocked(fetch).mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ ip: '1.2.3.4' }),
      } as unknown as Response);

      const ip = await fetchAndCacheIpAddress();
      expect(ip).toBe('1.2.3.4');
      expect(sessionStorage.getItem('hhr_audit_user_ip')).toBe('1.2.3.4');
    });

    it('should return cached IP without fetching', async () => {
      sessionStorage.setItem('hhr_audit_user_ip', '5.6.7.8');

      const ip = await fetchAndCacheIpAddress();
      expect(ip).toBe('5.6.7.8');
      expect(fetch).not.toHaveBeenCalled();
    });

    it('should ignore non-OK responses without attempting to parse JSON', async () => {
      const jsonSpy = vi.fn();
      vi.mocked(fetch).mockResolvedValue({
        ok: false,
        status: 503,
        json: jsonSpy,
      } as unknown as Response);

      const ip = await fetchAndCacheIpAddress();
      expect(ip).toBeUndefined();
      expect(jsonSpy).not.toHaveBeenCalled();
    });

    it('should still return IP when sessionStorage throws on write', async () => {
      vi.stubGlobal('sessionStorage', {
        getItem: vi.fn(() => null),
        setItem: vi.fn(() => {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }),
      });
      vi.mocked(fetch).mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ ip: '10.20.30.40' }),
      } as unknown as Response);

      const ip = await fetchAndCacheIpAddress();
      expect(ip).toBe('10.20.30.40');
      expect(loggerMocks.warn).not.toHaveBeenCalled();
    });

    it('should abort stalled IP lookup after timeout and release the in-flight guard', async () => {
      vi.useFakeTimers();
      try {
        let capturedSignal: AbortSignal | undefined;
        vi.mocked(fetch).mockImplementationOnce(
          (_url, init) =>
            new Promise((_resolve, reject) => {
              capturedSignal = init?.signal ?? undefined;
              capturedSignal?.addEventListener('abort', () =>
                reject(new DOMException('Aborted', 'AbortError'))
              );
            })
        );

        const pending = fetchAndCacheIpAddress();
        await vi.advanceTimersByTimeAsync(5_000);
        await expect(pending).resolves.toBeUndefined();
        expect(capturedSignal?.aborted).toBe(true);
        expect(loggerMocks.warn).toHaveBeenCalledWith(
          'Failed to fetch IP address',
          expect.anything()
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('should handle fetch errors gracefully', async () => {
      vi.mocked(fetch).mockRejectedValue(new Error('Network error'));

      const ip = await fetchAndCacheIpAddress();
      expect(ip).toBeUndefined();
      expect(loggerMocks.warn).toHaveBeenCalledWith(
        'Failed to fetch IP address',
        expect.any(Error)
      );
    });
  });
});
