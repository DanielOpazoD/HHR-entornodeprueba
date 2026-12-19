/**
 * @param {unknown} value
 * @returns {value is JsonRecord}
 */
const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * @template T
 * @param {T} value
 * @returns {T}
 */
const clonePlainValue = value => {
  if (Array.isArray(value)) return /** @type {T} */ (value.map(item => clonePlainValue(item)));
  if (
    value instanceof Date ||
    (value !== null &&
      typeof value === 'object' &&
      typeof (/** @type {{ toDate?: unknown }} */ (value).toDate) === 'function')
  ) {
    return value;
  }
  if (isPlainObject(value)) {
    return /** @type {T} */ (
      Object.fromEntries(
        Object.entries(value).map(([key, nested]) => [key, clonePlainValue(nested)])
      )
    );
  }
  return value;
};

/**
 * @param {unknown} value
 * @returns {number}
 */
const toMillis = value => {
  if (!value) return 0;
  if (
    typeof value === 'object' &&
    typeof (/** @type {{ toDate?: unknown }} */ (value).toDate) === 'function'
  ) {
    return /** @type {FirestoreTimestampLike} */ (value).toDate().getTime();
  }
  const millis =
    value instanceof Date || typeof value === 'string' || typeof value === 'number'
      ? new Date(value).getTime()
      : Number.NaN;
  return Number.isFinite(millis) ? millis : 0;
};

/**
 * @param {unknown} record
 * @param {string} path
 * @returns {unknown}
 */
const readValueAtPath = (record, path) =>
  String(path)
    .split('.')
    .reduce(
      /**
       * @param {unknown} current
       * @param {string} segment
       * @returns {unknown}
       */
      (current, segment) =>
        current !== null && typeof current === 'object'
          ? /** @type {JsonRecord} */ (current)[segment]
          : undefined,
      record
    );

module.exports = {
  clonePlainValue,
  isPlainObject,
  readValueAtPath,
  toMillis,
};
