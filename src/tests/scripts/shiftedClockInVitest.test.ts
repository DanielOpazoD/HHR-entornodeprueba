import { afterEach, describe, expect, it, vi } from 'vitest';

// Under `npm run test:at-date` the worker must start at that instant; otherwise, at the real one.
const start = process.env.SHIFTED_CLOCK_NOW
  ? Date.parse(process.env.SHIFTED_CLOCK_NOW)
  : Date.now();
const SUITE_MARGIN_MS = 60 * 60 * 1000;
const expectRunningFromStart = (instant: number) =>
  expect(Math.abs(instant - start)).toBeLessThan(SUITE_MARGIN_MS);

describe('clock seen by the tests', () => {
  afterEach(() => vi.useRealTimers());

  it('runs from the requested instant before and after fake timers', () => {
    expectRunningFromStart(new Date().getTime());
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2001-02-03T12:00:00Z'));
    expect(new Date().toISOString()).toBe('2001-02-03T12:00:00.000Z');
    vi.useRealTimers();
    expectRunningFromStart(new Date().getTime());
    expectRunningFromStart(Date.now());
  });
});
