import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import {
  calculateRutVerifier as clientCalculateRutVerifier,
  documentIdentityKey as clientDocumentIdentityKey,
  hasNonRutLetter as clientHasNonRutLetter,
  isValidRut as clientIsValidRut,
  normalizeRut as clientNormalizeRut,
} from '@/utils/rutUtils';
import { normalizeEmail as clientAuthNormalizeEmail } from '@/services/auth/authShared';
import { normalizeEmail as censusRecipientNormalizeEmail } from '@/shared/contracts/censusEmailRecipients';

const require = createRequire(import.meta.url);
const serverRutSupport = require('../../../functions/lib/runtime/rutSupport.js') as {
  calculateRutVerifier: (rutBody: unknown) => string;
  hasNonRutLetter: (value: unknown) => boolean;
  isValidRut: (rut: unknown) => boolean;
  normalizeRut: (rut: unknown) => string;
  patientDocumentIdentityKey: (value: unknown) => string;
};
const { normalizeRut: normalizeAccountRut, normalizeRecoveryEmail } =
  require('../../../functions/lib/accounts/accountPolicy.js') as {
    normalizeRut: (value: unknown) => string;
    normalizeRecoveryEmail: (value: unknown) => string;
  };
const { normalizeEmail: serverAuthNormalizeEmail } =
  require('../../../functions/lib/auth/authEmailUtils.js') as {
    normalizeEmail: (value: unknown) => string;
  };
const { normalizeEmailAddress: serverRecipientNormalizeEmail } =
  require('../../../functions/lib/mail/recipientPolicy.js') as {
    normalizeEmailAddress: (value: unknown) => string;
  };

describe('server identity normalization parity and characterization', () => {
  it('keeps functions/lib/runtime/rutSupport.js aligned with src/utils/rutUtils.ts', () => {
    const samples = [
      '',
      'SIN RUT',
      'RN',
      '11.111.111-1',
      '17.752.753-k',
      '17752753K',
      '11.111.111-2',
      '1-9',
      'P-12345678',
      'AB 12.345-6',
      '12345678K ',
      '12345678A',
      'K',
    ];

    for (const sample of samples) {
      expect(serverRutSupport.normalizeRut(sample)).toBe(clientNormalizeRut(sample));
      expect(serverRutSupport.hasNonRutLetter(sample)).toBe(clientHasNonRutLetter(sample));
      expect(serverRutSupport.isValidRut(sample)).toBe(clientIsValidRut(sample));
      expect(serverRutSupport.patientDocumentIdentityKey(sample)).toBe(
        clientDocumentIdentityKey(sample)
      );
    }

    for (const body of ['11111111', '17752753', '1', '22222222', '5555555']) {
      expect(serverRutSupport.calculateRutVerifier(body)).toBe(clientCalculateRutVerifier(body));
    }
  });

  it('preserves strict accountPolicy.normalizeRut constraints while using shared verifier math', () => {
    expect(normalizeAccountRut('11.111.111-1')).toBe('11111111-1');
    expect(normalizeAccountRut('17752753k')).toBe('17752753-K');
    expect(() => normalizeAccountRut('1-9')).toThrow();
    expect(() => normalizeAccountRut('01.111.111-1')).toThrow();
    expect(() => normalizeAccountRut('11.111.111-2')).toThrow();
    expect(() => normalizeAccountRut('P-12345678')).toThrow();
    expect(() => normalizeAccountRut(111111111)).toThrow();
  });

  it('characterizes current differences across the email normalizers before any future convergence', () => {
    // 1. Client auth normalizer removes internal whitespace (e.g., pasted email with spaces).
    expect(clientAuthNormalizeEmail('  User Name@HospitalHangaRoa.CL ')).toBe(
      'username@hospitalhangaroa.cl'
    );
    expect(clientAuthNormalizeEmail('')).toBe('');

    // 2. Census recipient contract trims outer spaces and lowercases without removing internal spaces.
    expect(censusRecipientNormalizeEmail('  User Name@HospitalHangaRoa.CL ')).toBe(
      'user name@hospitalhangaroa.cl'
    );

    // 3. Server auth email normalizer returns empty string for non-strings and keeps internal spaces.
    expect(serverAuthNormalizeEmail('  User Name@HospitalHangaRoa.CL ')).toBe(
      'user name@hospitalhangaroa.cl'
    );
    expect(serverAuthNormalizeEmail(null)).toBe('');
    expect(serverAuthNormalizeEmail(123)).toBe('');

    // 4. Server recipient policy matches server auth email normalization for strings and non-strings.
    expect(serverRecipientNormalizeEmail('  User Name@HospitalHangaRoa.CL ')).toBe(
      'user name@hospitalhangaroa.cl'
    );
    expect(serverRecipientNormalizeEmail(undefined)).toBe('');

    // 5. Account recovery email validates format and rejects internal @accounts.hhr.invalid addresses.
    expect(normalizeRecoveryEmail('  Nurse@HospitalHangaRoa.CL ')).toBe(
      'nurse@hospitalhangaroa.cl'
    );
    expect(() => normalizeRecoveryEmail('user name@hospitalhangaroa.cl')).toThrow();
    expect(() => normalizeRecoveryEmail('11111111-1@accounts.hhr.invalid')).toThrow();
  });
});
