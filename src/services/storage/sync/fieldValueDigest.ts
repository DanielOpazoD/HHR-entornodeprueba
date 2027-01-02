import { isRecord } from '@/utils/recordGuards';

/** A stored value as one text: map keys sorted, an absent value as null, a timestamp by instant. */
const canonicalValue = (value: unknown): string => {
  if (value === undefined || value === null) return 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalValue).join(',')}]`;
  if (value instanceof Date) {
    const millis = value.getTime();
    return JSON.stringify(
      `@${Math.floor(millis / 1000)}.${(((millis % 1000) + 1000) % 1000) * 1e6}`
    );
  }
  if (isRecord(value) && typeof value.toMillis === 'function')
    return JSON.stringify(`@${String(value.seconds)}.${String(value.nanoseconds)}`);
  if (isRecord(value))
    return `{${Object.keys(value)
      .filter(key => value[key] !== undefined)
      .sort()
      .map(key => `${JSON.stringify(key)}:${canonicalValue(value[key])}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
};

/** A 53-bit digest of the stored value (cyrb53), in base 36. Not a security measure. */
export const fieldValueDigest = (value: unknown): string => {
  const text = canonicalValue(value);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
};
