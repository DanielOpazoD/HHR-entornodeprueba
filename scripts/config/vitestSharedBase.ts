import path from 'node:path';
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
