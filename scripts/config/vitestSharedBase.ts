import fs from 'node:fs';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { extensionDirectory } from '@hhr/eloisa-extension/package';
import { extensionDownloadPlugin } from './extensionDownloadPlugin';
import { pinTestTimeZone } from './testTimeZone';

export const VITEST_SHARED_TEST_DEFAULTS = {
  globals: true,
  exclude: ['node_modules/**/*'],
  testTimeout: 30000,
  hookTimeout: 30000,
  teardownTimeout: 10000,
};

export const VITEST_ELOISA_SERVER_CONFIG = {
  deps: {
    inline: [/@hhr\/eloisa-extension\/extension\//],
  },
};

export const createVitestWorkspaceBase = (
  rootDir: string,
  extraAliases: Record<string, string> = {}
) => {
  pinTestTimeZone();
  return {
    plugins: [extensionDownloadPlugin(rootDir)],
    resolve: {
      alias: {
        ...extraAliases,
        '~/eloisa-extension': path.resolve(extensionDirectory),
        '@': path.resolve(rootDir, 'src'),
      },
    },
  };
};

const JSDOM_PRAGMA = /@vitest-environment\s+jsdom/;

const collectJsdomTsTestFiles = (rootDir: string, dir: string, results: string[]): void => {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectJsdomTsTestFiles(rootDir, fullPath, results);
      continue;
    }
    if (!entry.name.endsWith('.test.ts')) continue;
    const fd = fs.openSync(fullPath, 'r');
    try {
      const buffer = Buffer.alloc(160);
      const bytesRead = fs.readSync(fd, buffer, 0, buffer.length, 0);
      if (JSDOM_PRAGMA.test(buffer.toString('utf8', 0, bytesRead))) {
        results.push(path.relative(rootDir, fullPath).split(path.sep).join('/'));
      }
    } finally {
      fs.closeSync(fd);
    }
  }
};

export const createUnitVitestProjects = (
  rootDir: string,
  workspace: ReturnType<typeof createVitestWorkspaceBase>,
  extraExclude: readonly string[] = []
) => {
  const jsdomTsFiles: string[] = [];
  collectJsdomTsTestFiles(rootDir, path.join(rootDir, 'src', 'tests'), jsdomTsFiles);
  jsdomTsFiles.sort();

  const sharedExclude = [...VITEST_SHARED_TEST_DEFAULTS.exclude, ...extraExclude];

  return [
    {
      plugins: [...workspace.plugins],
      resolve: workspace.resolve,
      test: {
        ...VITEST_SHARED_TEST_DEFAULTS,
        name: 'node',
        environment: 'node',
        server: VITEST_ELOISA_SERVER_CONFIG,
        setupFiles: ['./src/tests/setup.ts'],
        include: ['src/tests/**/*.test.ts'],
        exclude: [...sharedExclude, ...jsdomTsFiles],
      },
    },
    {
      plugins: [...workspace.plugins, react()],
      resolve: workspace.resolve,
      test: {
        ...VITEST_SHARED_TEST_DEFAULTS,
        name: 'jsdom',
        environment: 'jsdom',
        server: VITEST_ELOISA_SERVER_CONFIG,
        setupFiles: ['./src/tests/setup.ts', './src/tests/setup.dom.ts'],
        include: ['src/tests/**/*.test.tsx', ...jsdomTsFiles],
        exclude: sharedExclude,
      },
    },
  ];
};
