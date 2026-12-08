/// <reference types="vitest" />
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { minsalSharedInteropPlugin } from './scripts/config/minsalSharedInteropPlugin';
import {
  createVitestWorkspaceBase,
  VITEST_ELOISA_SERVER_CONFIG,
  VITEST_SHARED_TEST_DEFAULTS,
} from './scripts/config/vitestSharedBase';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const workspace = createVitestWorkspaceBase(dirname);

export default defineConfig({
  plugins: [...workspace.plugins, minsalSharedInteropPlugin(dirname)],
  resolve: workspace.resolve,
  test: {
    ...VITEST_SHARED_TEST_DEFAULTS,
    environment: 'jsdom',
    server: VITEST_ELOISA_SERVER_CONFIG,
    include: ['src/tests/emulator-ui/**/*.test.ts', 'src/tests/emulator-ui/**/*.test.tsx'],
    setupFiles: ['./src/tests/emulator-ui/setup.ts'],
  },
});
