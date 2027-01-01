import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';

const preload = new URL('../lib/shiftedClock.mjs', import.meta.url).href;
const runAt = (now, code) =>
  spawnSync(process.execPath, ['--import', preload, '--input-type=module', '-e', code], {
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_OPTIONS: '',
      SHIFTED_CLOCK_NOW: now,
      SHIFTED_CLOCK_START: String(Date.now()),
    },
  });

describe('shifted clock', () => {
  it('moves only the current instant and keeps native dates', () => {
    const { stdout, stderr } = runAt(
      '2028-02-29T12:00:00.000Z',
      `console.log(JSON.stringify({
        now: new Date().toISOString().slice(0, 13),
        dateNow: new Date(Date.now()).toISOString().slice(0, 13),
        called: Date().includes('2028'),
        explicit: new Date('1990-01-01').toISOString(),
        epoch: new Date(0).getTime(),
        utc: Date.UTC(2026, 0, 1) === Date.parse('2026-01-01'),
        native: new Date() instanceof Date && new Date().constructor === Date,
        cloned: structuredClone(new Date()) instanceof Date,
        subclass: new (class Day extends Date { year() { return this.getUTCFullYear(); } })().year(),
      }))`
    );
    assert.equal(stderr, '');
    assert.deepEqual(JSON.parse(stdout), {
      now: '2028-02-29T12',
      dateNow: '2028-02-29T12',
      called: true,
      explicit: '1990-01-01T00:00:00.000Z',
      epoch: 0,
      utc: true,
      native: true,
      cloned: true,
      subclass: 2028,
    });
  });

  it('refuses a date it cannot read', () => {
    const { status, stderr } = runAt('mañana', '');
    assert.notEqual(status, 0);
    assert.match(stderr, /Invalid shifted clock/);
  });

  it('reaches the Vitest workers through the command', () => {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [
        'scripts/test-at-date.mjs',
        '2028-02-29T12:00:00Z',
        'src/tests/scripts/shiftedClockInVitest.test.ts',
      ],
      { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } }
    );
    assert.equal(status, 0, stdout + stderr);
    assert.match(stdout, /1 passed/);
  });
});
