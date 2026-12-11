/**
 * Export Password Generator
 *
 * Generates a high-entropy random password for encrypted census Excel exports.
 * This module has NO Firebase dependencies and can be used in both browser and Node.js.
 *
 * For Firestore persistence, use exportPasswordService.ts instead.
 */

const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PASSWORD_GROUPS = [4, 4, 4] as const;

const fillRandomBytes = (length: number): Uint8Array => {
  const bytes = new Uint8Array(length);
  if (typeof globalThis.crypto?.getRandomValues !== 'function') {
    throw new Error('Cryptographic random generator is unavailable for census export password.');
  }
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
};

/**
 * Generate a non-predictable 12-character export password formatted as XXXX-XXXX-XXXX
 * (~60 bits of entropy, excluding visually ambiguous characters 0/O/1/I).
 *
 * @param censusDate - The census date in YYYY-MM-DD format
 * @returns A cryptographically random password
 */
export const generateCensusPassword = (censusDate: string): string => {
  const [, month = ''] = censusDate.split('-');
  const normalizedMonth = month.padStart(2, '0').slice(0, 2);

  if (!/^\d{2}$/.test(normalizedMonth) || normalizedMonth === '00') {
    throw new Error(`Invalid census date for password generation: ${censusDate}`);
  }

  const totalChars = PASSWORD_GROUPS.reduce((sum, group) => sum + group, 0);
  const bytes = fillRandomBytes(totalChars);
  let cursor = 0;
  return PASSWORD_GROUPS.map(groupSize => {
    let chunk = '';
    for (let index = 0; index < groupSize; index += 1) {
      const byte = bytes[cursor] ?? 0;
      chunk += PASSWORD_ALPHABET[byte % PASSWORD_ALPHABET.length];
      cursor += 1;
    }
    return chunk;
  }).join('-');
};

/**
 * Alias for generateCensusPassword for backwards compatibility.
 */
export const getCensusPassword = generateCensusPassword;
