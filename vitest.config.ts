/// <reference types="vitest" />
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import {
  createVitestWorkspaceBase,
  VITEST_ELOISA_SERVER_CONFIG,
  VITEST_SHARED_TEST_DEFAULTS,
} from './scripts/config/vitestSharedBase';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const unitCoverageThresholdsPath = path.join(
  dirname,
  'scripts',
  'config',
  'unit-coverage-thresholds.json'
);
const unitCoverageThresholds = JSON.parse(fs.readFileSync(unitCoverageThresholdsPath, 'utf8'));
const workspace = createVitestWorkspaceBase(dirname, {
  '@/services/exporters/excelJsModuleLoader': path.resolve(
    dirname,
    'src/services/exporters/excelJsModuleLoader.node.ts'
  ),
});

export default defineConfig({
  plugins: [...workspace.plugins, react()],
  resolve: workspace.resolve,
  test: {
    ...VITEST_SHARED_TEST_DEFAULTS,
    environment: 'node',
    server: VITEST_ELOISA_SERVER_CONFIG,
    setupFiles: ['./src/tests/setup.ts'],
    include: ['src/tests/**/*.test.ts', 'src/tests/**/*.test.tsx'],
    exclude: [
      ...VITEST_SHARED_TEST_DEFAULTS.exclude,
      'src/tests/emulator/**',
      'src/tests/emulator-ui/**',
      'src/tests/security/firestore-rules.test.ts',
      'src/tests/security/storage-rules.test.ts',
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      thresholds: unitCoverageThresholds,
      exclude: [
        'node_modules/',
        'dist/',
        'src/tests/setup.ts',
        '**/*.d.ts',
        '**/*.test.ts',
        '**/*.test.tsx',
      ],
    },
  },
});
