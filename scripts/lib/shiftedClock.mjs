/**
 * Preload for `scripts/test-at-date.mjs`: shifts the device clock of a Node process and its workers
 * so that «now» starts at `SHIFTED_CLOCK_NOW` and keeps running. Only `new Date()`, `Date()` and
 * `Date.now()` change; a date built from a value stays as written.
 */
const target = process.env.SHIFTED_CLOCK_NOW;

if (target) {
  const NativeDate = globalThis.Date;
  const offset = NativeDate.parse(target) - Number(process.env.SHIFTED_CLOCK_START);
  if (!Number.isFinite(offset)) throw new Error(`Invalid shifted clock: ${target}`);
  const now = () => NativeDate.now() + offset;

  // A function, not a subclass or a Proxy: the instances stay native, so `constructor === Date`,
  // `structuredClone` and Vitest's fake timers behave as with the real clock.
  const ShiftedDate = function Date(...args) {
    if (!new.target) return new NativeDate(now()).toString();
    const constructor = new.target === ShiftedDate ? NativeDate : new.target;
    return Reflect.construct(NativeDate, args.length > 0 ? args : [now()], constructor);
  };
  Object.defineProperty(ShiftedDate, 'length', { value: NativeDate.length });
  ShiftedDate.prototype = NativeDate.prototype;
  ShiftedDate.now = now;
  ShiftedDate.parse = NativeDate.parse;
  ShiftedDate.UTC = NativeDate.UTC;
  NativeDate.prototype.constructor = ShiftedDate;
  globalThis.Date = ShiftedDate;
}
