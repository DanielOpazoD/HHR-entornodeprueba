const EMAIL_REGEX = /([A-Z0-9._%+-]+)@([A-Z0-9.-]+\.[A-Z]{2,})/gi;
const RUT_FORMATTED_REGEX = /\b\d{1,2}(?:\.\d{3}){2}-[\dkK]\b/g;
const RUT_COMPACT_REGEX = /\b\d{7,8}-[\dkK]\b/g;
const SENSITIVE_KEYS_LOWER = new Set([
  'authorization',
  'client_email',
  'docid',
  'email',
  'fullname',
  'full_name',
  'path',
  'patientname',
  'patient_name',
  'patientrut',
  'patient_rut',
  'private_key',
  'run',
  'rut',
  'token',
]);

/**
 * @overload
 * @param {string} value
 * @returns {string}
 */
/**
 * @overload
 * @param {unknown} value
 * @returns {unknown}
 */
/**
 * @param {unknown} value
 * @returns {unknown}
 */
const redactText = value =>
  typeof value === 'string'
    ? value
        .replace(EMAIL_REGEX, '[redacted-email]')
        .replace(RUT_FORMATTED_REGEX, '[redacted-rut]')
        .replace(RUT_COMPACT_REGEX, '[redacted-rut]')
    : value;

/**
 * @param {unknown} error
 * @returns {unknown}
 */
const redactError = error => {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: redactText(error.message),
    };
  }

  if (typeof error === 'string') {
    return redactText(error);
  }

  return error;
};

/**
 * @param {unknown} value
 * @returns {unknown}
 */
const sanitizeLogValue = value => {
  if (value == null) return value;
  if (typeof value === 'string') return redactText(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) return redactError(value);
  if (Array.isArray(value)) {
    return value.map(item => sanitizeLogValue(item));
  }
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, nestedValue]) => [
        key,
        SENSITIVE_KEYS_LOWER.has(key.toLowerCase()) ? '[redacted]' : sanitizeLogValue(nestedValue),
      ])
    );
  }

  return value;
};

module.exports = {
  redactError,
  redactText,
  sanitizeLogValue,
};
