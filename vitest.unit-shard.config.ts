import { defineConfig } from 'vitest/config';
import base from './vitest.config';

export const UNIT_SHARD_EXCLUDED_GLOBS = [
  'src/tests/security/firestore-rules.test.ts',
  'src/tests/security/storage-rules.test.ts',
  'src/tests/services/storage/syncQueueLoad.test.ts',
  'src/tests/rayen-import/rayenSyncAcceptance.test.ts',
  'src/tests/rayen-import/eloisaReaderPrototype.test.ts',
  'src/tests/emulator/**',
  'src/tests/emulator-ui/**',
] as const;

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    exclude: [...(base.test?.exclude ?? ['node_modules/**/*']), ...UNIT_SHARD_EXCLUDED_GLOBS],
  },
});
