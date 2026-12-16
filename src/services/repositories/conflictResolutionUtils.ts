import { isPlainObject } from '@/utils/recordGuards';

export { isPlainObject };

export const getValueAtPath = (source: unknown, path: string): unknown => {
  const parts = path.split('.');
  let cursor: unknown = source;

  for (const part of parts) {
    if (cursor == null) {
      return undefined;
    }
    if (Array.isArray(cursor)) {
      const index = Number(part);
      cursor = Number.isNaN(index) ? undefined : cursor[index];
      continue;
    }
    if (typeof cursor === 'object') {
      cursor = (cursor as Record<string, unknown>)[part];
      continue;
    }
    return undefined;
  }

  return cursor;
};

const isJsonNullScalar = (value: unknown): boolean =>
  value === null || (typeof value === 'number' && !Number.isFinite(value));

const isOmittedInJsonObject = (value: unknown): boolean =>
  value === undefined || typeof value === 'function' || typeof value === 'symbol';

const isComparableEqual = (left: unknown, right: unknown, inArray: boolean): boolean => {
  if (left === right) return true;

  const leftIsNull = isJsonNullScalar(left) || (inArray && isOmittedInJsonObject(left));
  const rightIsNull = isJsonNullScalar(right) || (inArray && isOmittedInJsonObject(right));
  if (leftIsNull || rightIsNull) return leftIsNull && rightIsNull;

  if (!inArray && isOmittedInJsonObject(left) && isOmittedInJsonObject(right)) return true;
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) {
    return false;
  }

  const leftIsArray = Array.isArray(left);
  if (leftIsArray !== Array.isArray(right)) return false;
  if (leftIsArray) {
    const rightArr = right as unknown[];
    if ((left as unknown[]).length !== rightArr.length) return false;
    for (let i = 0; i < (left as unknown[]).length; i += 1) {
      if (!isComparableEqual((left as unknown[])[i], rightArr[i], true)) return false;
    }
    return true;
  }

  const leftObj = left as Record<string, unknown>;
  const rightObj = right as Record<string, unknown>;
  for (const key of Object.keys(leftObj)) {
    const leftVal = leftObj[key];
    if (isOmittedInJsonObject(leftVal)) continue;
    if (!Object.prototype.propertyIsEnumerable.call(rightObj, key)) return false;
    const rightVal = rightObj[key];
    if (isOmittedInJsonObject(rightVal)) return false;
    if (!isComparableEqual(leftVal, rightVal, false)) return false;
  }
  for (const key of Object.keys(rightObj)) {
    if (isOmittedInJsonObject(rightObj[key])) continue;
    if (
      !Object.prototype.propertyIsEnumerable.call(leftObj, key) ||
      isOmittedInJsonObject(leftObj[key])
    ) {
      return false;
    }
  }
  return true;
};

/** Key order and Firestore-omitted undefined values do not change a value. */
export const hasSameComparableValue = (left: unknown, right: unknown): boolean =>
  isComparableEqual(left, right, false);

/** Compare every requested patch path after normalizing Firestore-omitted undefined values. */
export const hasSameValuesAtPaths = (
  source: unknown,
  expectedValues: Record<string, unknown>
): boolean =>
  Object.entries(expectedValues).every(([path, expected]) =>
    hasSameComparableValue(getValueAtPath(source, path), expected)
  );

// Map keeps each ID's first position and last value. Items without an ID use their full contents.
export const indexItemsById = <T>(...lists: T[][]): Map<string, T> => {
  const items = new Map<string, T>();
  for (const list of lists) {
    list.forEach(item => {
      const id =
        item && typeof item === 'object' && 'id' in item
          ? String(item.id ?? JSON.stringify(item))
          : JSON.stringify(item);
      items.set(id, item);
    });
  }
  return items;
};

export const normalizeChangedPaths = (changedPaths?: string[]): string[] => {
  if (!changedPaths || changedPaths.length === 0) return [];
  return Array.from(new Set(changedPaths.map(path => path.trim()).filter(Boolean)));
};

export const toMillis = (value: string | undefined): number => {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

export const toIso = (value: number): string => new Date(value || Date.now()).toISOString();

export const isPrimitive = (value: unknown): value is string | number | boolean =>
  ['string', 'number', 'boolean'].includes(typeof value);

/**
 * Reads a field by a key known only at run time, exactly as `source[key]` does: a stored object may
 * carry keys its type omits, and a legacy day may hold a primitive there, which an index read boxes.
 */
export const readField = (source: object, key: string): unknown =>
  Reflect.get(Object(source), key, source);
