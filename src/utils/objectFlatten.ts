/**
 * Recursively flattens a plain nested object into dot-delimited keys without
 * pulling Firebase SDK types into non-Firestore callers.
 */
export const flattenPlainObject = (
  obj: object,
  prefix = '',
  isPreservedValue: (value: unknown, path: string) => boolean = value => value instanceof Date
): Record<string, unknown> => {
  const entries: [string, unknown][] = Object.entries(obj);
  if (entries.length === 0) {
    return prefix ? { [prefix]: {} } : {};
  }

  return entries.reduce((acc: Record<string, unknown>, [k, val]) => {
    const path = prefix ? `${prefix}.${k}` : k;
    if (
      typeof val === 'object' &&
      val !== null &&
      !Array.isArray(val) &&
      !isPreservedValue(val, path)
    ) {
      Object.assign(acc, flattenPlainObject(val, path, isPreservedValue));
    } else {
      acc[path] = val;
    }
    return acc;
  }, {});
};
