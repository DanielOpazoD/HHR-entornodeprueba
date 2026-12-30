import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  isRetryableError,
  errorService,
  logError,
  getUserFriendlyErrorMessage,
} from '@/services/utils/errorService';
import { classifyErrorForService } from '@/services/utils/errorServiceController';

describe('errorService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('isRetryableError', () => {
    it('returns true for retryable codes', () => {
      expect(isRetryableError({ code: 'unavailable' })).toBe(true);
      expect(isRetryableError({ code: 'resource-exhausted' })).toBe(true);
    });

    it('returns false for non-retryable codes', () => {
      expect(isRetryableError({ code: 'permission-denied' })).toBe(false);
      expect(isRetryableError({})).toBe(false);
    });
  });

  describe('logError', () => {
    it('forwards logged errors to errorService.logError', () => {
      const spy = vi.spyOn(errorService, 'logError');
      logError('Test error');
      expect(spy).toHaveBeenCalledWith({
        message: 'Test error',
        error: undefined,
        context: undefined,
      });
      spy.mockRestore();
    });
  });

  describe('getUserFriendlyErrorMessage', () => {
    it('translates firebase auth errors', () => {
      expect(getUserFriendlyErrorMessage({ code: 'auth/wrong-password' })).toContain('Contraseña');
    });

    it('translates network errors', () => {
      expect(getUserFriendlyErrorMessage({ message: 'network error' })).toContain('conexión');
    });

    it('translates stale chunk load errors into an update instruction', () => {
      expect(
        getUserFriendlyErrorMessage(
          new TypeError(
            'Failed to fetch dynamically imported module: https://hhr-hospitalizados.app/assets/clinicalDayCarryover-DBfXkKMx.js'
          )
        )
      ).toContain('nueva versión disponible');
    });

    it('returns default for unknown errors', () => {
      expect(getUserFriendlyErrorMessage({})).toContain('error');
    });
  });

  describe('classifyErrorForService', () => {
    it('classifies retryable firebase errors with severity and friendly message', () => {
      expect(classifyErrorForService({ code: 'unavailable', message: 'network down' })).toEqual(
        expect.objectContaining({
          severity: 'critical',
          retryable: true,
          userFriendlyMessage: expect.stringContaining('Servicio temporalmente no disponible'),
          code: 'unavailable',
        })
      );
    });
  });
});
