#!/usr/bin/env node
/**
 * Runs the unit suite as if today were another day, to find tests that only pass on some dates
 * (a fixed birth date that gains a year, «this month» in January) before the calendar does.
 *
 *   npm run test:at-date -- 2028-01-01T12:00:00Z
 *   npm run test:at-date -- 2028-02-29 src/tests/rayen-import
 *
 * A test that fails here and passes today must pin its clock with `vi.setSystemTime`.
 */
import { spawnSync } from 'node:child_process';

const [date, ...vitestArgs] = process.argv.slice(2);
if (!date || Number.isNaN(Date.parse(date))) {
  console.error('Uso: npm run test:at-date -- <fecha ISO> [archivos u opciones de vitest]');
  process.exit(2);
}

const preload = new URL('./lib/shiftedClock.mjs', import.meta.url).href;
const { status } = spawnSync(
  process.execPath,
  [
    'node_modules/vitest/vitest.mjs',
    'run',
    '--config',
    'vitest.unit-shard.config.ts',
    ...vitestArgs,
  ],
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import ${preload}`.trim(),
      SHIFTED_CLOCK_NOW: new Date(date).toISOString(),
      SHIFTED_CLOCK_START: String(Date.now()),
    },
  }
);
process.exit(status ?? 1);
