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

export default defineConfig({
  plugins: workspace.plugins,
  resolve: workspace.resolve,
  test: {
    ...VITEST_SHARED_TEST_DEFAULTS,
    environment: 'node',
    server: VITEST_ELOISA_SERVER_CONFIG,
    include: ['src/tests/emulator/**/*.test.ts'],
    setupFiles: ['./src/tests/emulator/setup.ts'],
  },
});
