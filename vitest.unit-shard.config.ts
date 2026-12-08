import { createUnitVitestConfig } from './vitest.config';

export const UNIT_SHARD_EXCLUDED_GLOBS = [
  'src/tests/security/firestore-rules.test.ts',
  'src/tests/security/storage-rules.test.ts',
  'src/tests/services/storage/syncQueueLoad.test.ts',
  'src/tests/support/clinicalSyncSimulator/**',
  'src/tests/emulator/**',
  'src/tests/emulator-ui/**',
] as const;

export default createUnitVitestConfig(UNIT_SHARD_EXCLUDED_GLOBS);
