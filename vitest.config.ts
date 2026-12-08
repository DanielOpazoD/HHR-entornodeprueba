/// <reference types="vitest" />
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import {
  createUnitVitestProjects,
  createVitestWorkspaceBase,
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

export const createUnitVitestConfig = (extraExclude: readonly string[] = []) =>
  defineConfig({
    test: {
      ...VITEST_SHARED_TEST_DEFAULTS,
      exclude: [...VITEST_SHARED_TEST_DEFAULTS.exclude, ...extraExclude],
      projects: createUnitVitestProjects(dirname, workspace, extraExclude),
      coverage: {
        provider: 'v8',
        reporter: ['text', 'json', 'html'],
        thresholds: unitCoverageThresholds,
        exclude: [
          'node_modules/',
          'dist/',
          'src/tests/setup.ts',
          'src/tests/setup.dom.ts',
          '**/*.d.ts',
          '**/*.test.ts',
          '**/*.test.tsx',
        ],
      },
    },
  });

export default createUnitVitestConfig();
