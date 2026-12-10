import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { hasSameComparableValue } from '@/services/repositories/conflictResolutionUtils';

const referenceToComparablePatchValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(referenceToComparablePatchValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entryValue]) => entryValue !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entryValue]) => [key, referenceToComparablePatchValue(entryValue)])
  );
};

const referenceHasSameComparableValue = (left: unknown, right: unknown): boolean =>
  JSON.stringify(referenceToComparablePatchValue(left)) ===
  JSON.stringify(referenceToComparablePatchValue(right));

const comparableValueArb: fc.Arbitrary<unknown> = fc.letrec(tie => ({
  scalar: fc.oneof(
    fc.constant(undefined),
    fc.constant(null),
    fc.boolean(),
    fc.integer({ min: -100, max: 100 }),
    fc.constantFrom(0, -0, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
    fc.string({ maxLength: 12 })
  ),
  node: fc.oneof(
    { depthSize: 'small' },
    tie('scalar'),
    fc.array(tie('node'), { maxLength: 4 }),
    fc.dictionary(fc.constantFrom('a', 'b', 'c', 'd', 'e'), tie('node'), { maxKeys: 5 })
  ),
})).node;

describe('conflictResolutionUtils.hasSameComparableValue', () => {
  it('matches canonical sorted JSON comparison across random nested structures', () => {
    fc.assert(
      fc.property(comparableValueArb, comparableValueArb, (left, right) => {
        expect(hasSameComparableValue(left, right)).toBe(
          referenceHasSameComparableValue(left, right)
        );
      }),
      { numRuns: 500 }
    );
  });

  it('ignores object key order and omitted undefined properties', () => {
    expect(
      hasSameComparableValue(
        { b: 2, a: 1, ignored: undefined },
        { a: 1, b: 2, otherIgnored: undefined }
      )
    ).toBe(true);
    expect(hasSameComparableValue([1, undefined, null], [1, null, Number.NaN])).toBe(true);
    expect(hasSameComparableValue(undefined, null)).toBe(false);
    expect(hasSameComparableValue(Number.NaN, null)).toBe(true);
    expect(hasSameComparableValue({ a: 1 }, { a: 2 })).toBe(false);
  });
});
