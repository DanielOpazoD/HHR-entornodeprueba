import { describe, expect, it } from 'vitest';
import { maskRut } from '@/types/auditLogTypes';
import { getErrorMessage } from '@/types/valueTypes';

describe('audit types', () => {
  describe('maskRut', () => {
    it('should mask full RUT with verifier digit', () => {
      const masked = maskRut('12.345.678-9');
      expect(masked).toBe('12.345.***-*');
    });

    it('should mask RUT without dots', () => {
      const masked = maskRut('12345678-9');
      expect(masked).toBe('12345***-*');
    });

    it('should mask RUT with K verifier', () => {
      const masked = maskRut('12.345.678-K');
      expect(masked).toBe('12.345.***-*');
    });

    it('should return *** for empty string', () => {
      const masked = maskRut('');
      expect(masked).toBe('***');
    });

    it('should return *** for very short RUT', () => {
      const masked = maskRut('12');
      expect(masked).toBe('***');
    });

    it('should handle RUT without hyphen', () => {
      const masked = maskRut('123456789');
      expect(masked).toBe('12345***');
    });

    it('should handle undefined-like input', () => {
      const masked = maskRut(null as unknown as string);
      expect(masked).toBe('***');
    });

    it('should mask correctly for minimum valid length', () => {
      const masked = maskRut('1234');
      expect(masked.includes('***')).toBe(true);
    });

    it('should preserve first digits for longer RUTs', () => {
      const masked = maskRut('22.222.222-2');
      expect(masked.startsWith('22.222')).toBe(true);
    });
  });
});

describe('valueTypes', () => {
  describe('getErrorMessage', () => {
    it('should return message from Error instance', () => {
      const error = new Error('Test error message');
      expect(getErrorMessage(error)).toBe('Test error message');
    });

    it('should return string directly if error is a string', () => {
      expect(getErrorMessage('String error')).toBe('String error');
    });

    it('should return message from object with message property', () => {
      const errorObj = { message: 'Object error message' };
      expect(getErrorMessage(errorObj)).toBe('Object error message');
    });

    it('should return default message for null', () => {
      expect(getErrorMessage(null)).toBe('An unknown error occurred');
    });

    it('should return default message for undefined', () => {
      expect(getErrorMessage(undefined)).toBe('An unknown error occurred');
    });

    it('should return default message for number', () => {
      expect(getErrorMessage(123)).toBe('An unknown error occurred');
    });

    it('should return default message for empty object', () => {
      expect(getErrorMessage({})).toBe('An unknown error occurred');
    });

    it('should handle object with non-string message', () => {
      const errorObj = { message: 12345 };
      expect(getErrorMessage(errorObj)).toBe('12345');
    });
  });
});
