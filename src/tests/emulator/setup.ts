import { wrapConsoleForOperationalNoise } from '@/tests/utils/operationalConsoleNoiseFilter';

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error(
    'Firestore emulator required (FIRESTORE_EMULATOR_HOST is not set). Run with npm run test:emulator:sync:ci.'
  );
}

if (
  process.env.EMULATOR_SUITE === 'accounts' &&
  (!process.env.FIREBASE_AUTH_EMULATOR_HOST || !process.env.FIREBASE_STORAGE_EMULATOR_HOST)
) {
  throw new Error(
    'Auth and Storage emulators required (FIREBASE_AUTH_EMULATOR_HOST and FIREBASE_STORAGE_EMULATOR_HOST must be set). Run with npm run test:accounts:emulator:ci.'
  );
}

wrapConsoleForOperationalNoise(['warn', 'error']);
