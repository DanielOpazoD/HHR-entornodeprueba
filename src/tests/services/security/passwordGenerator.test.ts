import { describe, it, expect } from 'vitest';
import { generateCensusPassword, getCensusPassword } from '@/utils/passwordGenerator';

describe('passwordGenerator', () => {
  it('should generate a non-predictable 12-char grouped password without ambiguous characters', () => {
    const pin = generateCensusPassword('2025-04-18');
    expect(pin).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(pin).not.toBe('0404');
  });

  it('should generate unique random passwords across consecutive calls for the same date', () => {
    const generated = new Set(
      Array.from({ length: 16 }, () => generateCensusPassword('2025-04-18'))
    );
    expect(generated.size).toBe(16);
  });

  it('should reject invalid census dates', () => {
    expect(() => generateCensusPassword('invalid')).toThrow(/Invalid census date/);
    expect(() => generateCensusPassword('2025-00-01')).toThrow(/Invalid census date/);
  });

  it('should have getCensusPassword as an alias', () => {
    expect(getCensusPassword).toBe(generateCensusPassword);
  });
});
