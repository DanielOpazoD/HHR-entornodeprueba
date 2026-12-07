import { extensionDirectory } from '@hhr/eloisa-extension/package';
import { minsalSharedInteropPlugin } from './scripts/config/minsalSharedInteropPlugin';
import { extensionDownloadPlugin } from './scripts/config/extensionDownloadPlugin';
/// <reference types="vitest" />
import { defineConfig } from 'vitest/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { pinTestTimeZone } from './scripts/config/testTimeZone';

pinTestTimeZone();

const dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [extensionDownloadPlugin(dirname), minsalSharedInteropPlugin(dirname)],
  resolve: {
    alias: {
      '~/eloisa-extension': path.resolve(extensionDirectory),
      '@': path.resolve(dirname, 'src'),
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    server: {
      deps: {
        inline: [/@hhr\/eloisa-extension\/extension\//],
      },
    },
    include: ['src/tests/emulator-ui/**/*.test.ts', 'src/tests/emulator-ui/**/*.test.tsx'],
    setupFiles: ['./src/tests/emulator-ui/setup.ts'],
    exclude: ['node_modules/**/*'],
    testTimeout: 30000,
    hookTimeout: 30000,
    teardownTimeout: 10000,
  },
});
