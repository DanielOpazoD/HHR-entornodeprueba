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
