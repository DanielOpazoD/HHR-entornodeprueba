/**
 * Shared server-side Chilean RUT and document identity primitives.
 * Kept zero-dependency for targeted Cloud Function cold starts and verified for parity
 * with `src/utils/rutUtils.ts` by `src/tests/functions/serverIdentityNormalization.test.ts`.
 */

/**
 * @param {unknown} rut
 * @returns {string}
 */
const normalizeRut = rut =>
  String(rut ?? '')
    .replace(/[^0-9kK]/g, '')
    .toUpperCase();

/**
 * @param {unknown} value
 * @returns {boolean}
 */
const hasNonRutLetter = value =>
  /\p{L}/u.test(String(value ?? '').replace(/[kK](?=[^\p{L}\p{N}]*$)/u, ''));

/**
 * @param {unknown} rutBody
 * @returns {string}
 */
const calculateRutVerifier = rutBody => {
  const cleaned = String(rutBody ?? '').replace(/\D/g, '');
  let sum = 0;
  let multiplier = 2;
  for (let i = cleaned.length - 1; i >= 0; i -= 1) {
    sum += Number.parseInt(cleaned.charAt(i), 10) * multiplier;
    multiplier = multiplier === 7 ? 2 : multiplier + 1;
  }
  const remainder = 11 - (sum % 11);
  if (remainder === 11) return '0';
  if (remainder === 10) return 'K';
  return String(remainder);
};

/**
 * @param {unknown} rut
 * @returns {boolean}
 */
const isValidRut = rut => {
  if (!rut || hasNonRutLetter(rut)) return false;
  const cleaned = normalizeRut(rut);
  if (cleaned.length < 2 || cleaned.length > 9) return false;
  const body = cleaned.slice(0, -1);
  const verifier = cleaned.slice(-1);
  if (!/^\d+$/.test(body)) return false;
  return verifier === calculateRutVerifier(body);
};

/**
 * @param {unknown} value
 * @returns {string}
 */
const patientDocumentIdentityKey = value => {
  const text = String(value || '');
  if (!/\d/.test(text)) return '';
  return hasNonRutLetter(text)
    ? `passport:${text.toUpperCase().replace(/[\s.-]/g, '')}`
    : normalizeRut(text);
};

module.exports = {
  calculateRutVerifier,
  hasNonRutLetter,
  isValidRut,
  normalizeRut,
  patientDocumentIdentityKey,
};
