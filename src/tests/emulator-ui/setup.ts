import 'fake-indexeddb/auto';
import { notifyManager } from '@tanstack/react-query';
import { act, configure } from '@testing-library/react';
import { afterAll, vi } from 'vitest';
import {
  createEmulatorFirebaseConfigMock,
  resetEmulatorFirebaseBinding,
} from '@/tests/emulator/emulatorFirebaseBinding';
import { wrapConsoleForOperationalNoise } from '@/tests/utils/operationalConsoleNoiseFilter';

vi.mock('@/services/firebase-runtime/firebaseConfig', () => createEmulatorFirebaseConfigMock());

afterAll(() => {
  resetEmulatorFirebaseBinding();
});

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error(
    'Firestore emulator required (FIRESTORE_EMULATOR_HOST is not set). Run with npm run test:emulator:sync:ci -- --suite ui.'
  );
}

wrapConsoleForOperationalNoise(['warn', 'error']);

// Emulator UI suites run 35 files concurrently against a live Firestore emulator;
// Testing Library's default 1 s asyncUtilTimeout trips under CI CPU contention.
configure({ asyncUtilTimeout: 5_000 });

(
  globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT: boolean;
  }
).IS_REACT_ACT_ENVIRONMENT = true;
notifyManager.setNotifyFunction(callback => {
  act(callback);
});

if (typeof globalThis.crypto === 'undefined') {
  Object.defineProperty(globalThis, 'crypto', {
    value: {
      randomUUID: () => '00000000-0000-0000-0000-000000000000',
    },
    configurable: true,
  });
} else if (typeof globalThis.crypto.randomUUID !== 'function') {
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    value: () => '00000000-0000-0000-0000-000000000000',
    configurable: true,
  });
}
