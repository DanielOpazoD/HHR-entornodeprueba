/**
 * Recursively flattens a plain nested object into dot-delimited keys without
 * pulling Firebase SDK types into non-Firestore callers.
 */
export const flattenPlainObject = (
  obj: object,
  prefix = '',
  isPreservedValue: (value: unknown) => boolean = value => value instanceof Date
): Record<string, unknown> => {
  const entries: [string, unknown][] = Object.entries(obj);
  if (entries.length === 0) {
    return prefix ? { [prefix]: {} } : {};
  }

  return entries.reduce((acc: Record<string, unknown>, [k, val]) => {
    const pre = prefix.length ? `${prefix}.` : '';
    if (typeof val === 'object' && val !== null && !Array.isArray(val) && !isPreservedValue(val)) {
      Object.assign(acc, flattenPlainObject(val, pre + k, isPreservedValue));
    } else {
      acc[pre + k] = val;
    }
    return acc;
  }, {});
};
