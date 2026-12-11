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
  plugins: [...workspace.plugins],
  resolve: workspace.resolve,
  test: {
    ...VITEST_SHARED_TEST_DEFAULTS,
    environment: 'jsdom',
    maxWorkers: process.env.CI ? 2 : undefined,
    server: VITEST_ELOISA_SERVER_CONFIG,
    include: ['src/tests/emulator-ui/**/*.test.ts', 'src/tests/emulator-ui/**/*.test.tsx'],
    setupFiles: ['./src/tests/emulator-ui/setup.ts'],
  },
});
