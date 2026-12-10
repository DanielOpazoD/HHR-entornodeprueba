/// <reference types="vitest" />
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import {
  createVitestWorkspaceBase,
  VITEST_ELOISA_SERVER_CONFIG,
  VITEST_SHARED_TEST_DEFAULTS,
} from './scripts/config/vitestSharedBase';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const workspace = createVitestWorkspaceBase(dirname);

const ACCOUNTS_EMULATOR_FILES = [
  'src/tests/emulator/nursing-accounts.emulator.test.ts',
  'src/tests/emulator/nursing-handoff-device.emulator.test.ts',
];
const isAccountsSuite = process.env.EMULATOR_SUITE === 'accounts';

export default defineConfig({
  plugins: workspace.plugins,
  resolve: workspace.resolve,
  test: {
    ...VITEST_SHARED_TEST_DEFAULTS,
    environment: 'node',
    server: VITEST_ELOISA_SERVER_CONFIG,
    include: isAccountsSuite ? ACCOUNTS_EMULATOR_FILES : ['src/tests/emulator/**/*.test.ts'],
    exclude: isAccountsSuite
      ? VITEST_SHARED_TEST_DEFAULTS.exclude
      : [...VITEST_SHARED_TEST_DEFAULTS.exclude, ...ACCOUNTS_EMULATOR_FILES],
    setupFiles: ['./src/tests/emulator/setup.ts'],
  },
});
