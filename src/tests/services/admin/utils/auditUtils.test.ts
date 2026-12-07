import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { User } from 'firebase/auth';
import { getCurrentUserEmail, getCurrentUserUid } from '@/services/admin/utils/auditUtils';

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

const defaultLocalStorage = globalThis.localStorage;

describe('auditUtils', () => {
  const setCurrentUser = (user: Partial<User> | null) => {
    authRuntimeMocks.getCurrentUser.mockReturnValue(user as User | null);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  afterEach(() => {
    vi.stubGlobal('localStorage', defaultLocalStorage);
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
});
