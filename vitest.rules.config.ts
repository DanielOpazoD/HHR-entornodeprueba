/// <reference types="vitest" />
import { defineConfig } from 'vitest/config';
import { VITEST_SHARED_TEST_DEFAULTS } from './scripts/config/vitestSharedBase';

export default defineConfig({
  test: {
    ...VITEST_SHARED_TEST_DEFAULTS,
    environment: 'node',
    include: [
      'src/tests/security/firestore-rules.test.ts',
      'src/tests/security/storage-rules.test.ts',
    ],
  },
});
