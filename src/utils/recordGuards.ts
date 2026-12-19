/**
 * Narrow an unknown value to a non-null, non-array object record.
 * Excludes primitive values, null, undefined, and arrays.
 */
export const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Alias of `isPlainObject` for callers that prefer `isRecord` naming. */
export const isRecord = isPlainObject;

/** Returns `value` as a plain record, or `{}` when it is not a plain object. */
export const asRecord = (value: unknown): Record<string, unknown> =>
  isPlainObject(value) ? value : {};

/** Recursively strips `undefined` entries from arrays and plain objects (safe for Firestore writes). */
export const stripUndefinedValues = <T>(value: T): T => {
  if (Array.isArray(value)) {
    return value.map(item => stripUndefinedValues(item)).filter(item => item !== undefined) as T;
  }

  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, nested]) => nested !== undefined)
      .map(([key, nested]) => [key, stripUndefinedValues(nested)]);
    return Object.fromEntries(entries) as T;
  }

  return value;
};
