import { describe, it, expect } from 'vitest';
import { splitPatientName, calculateAge, formatDateToCL } from '@/utils/clinicalUtils';

describe('clinicalUtils', () => {
  it.each([
    ['Munilep', ['Munilep', '', '']],
    ['Munilep Vecasu', ['Munilep', 'Vecasu', '']],
    ['Munilep Vecasu Acese', ['Munilep', 'Vecasu', 'Acese']],
    ['Juan Carlos De La Fuente Perez', ['Juan Carlos De La', 'Fuente', 'Perez']],
  ] as const)('splitPatientName separa los componentes de %s', (name, expected) => {
    expect(splitPatientName(name)).toEqual(expected);
  });

  describe('calculateAge', () => {
    it.each(['15-02-1990', '1990-02-15'])('acepta la fecha %s', date => {
      expect(calculateAge(date)).toMatch(/\d+ años/);
    });

    it('should return empty for invalid', () => {
      expect(calculateAge(undefined)).toBe('');
      expect(calculateAge('invalid')).toBe('');
      expect(calculateAge('2026-99-99')).toBe('');
      expect(calculateAge('abcd-ef-gh')).toBe('');
      expect(calculateAge('2026-02-31')).toBe('');
      expect(calculateAge('31-02-1990')).toBe('');
    });
  });

  describe('formatDateToCL', () => {
    it('should convert YYYY-MM-DD to DD-MM-YYYY', () => {
      expect(formatDateToCL('2026-02-15')).toBe('15-02-2026');
    });

    it('should keep DD-MM-YYYY', () => {
      expect(formatDateToCL('15-02-2026')).toBe('15-02-2026');
    });

    it('should return empty for empty input', () => {
      expect(formatDateToCL(undefined)).toBe('');
    });
  });
});
