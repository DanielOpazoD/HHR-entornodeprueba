import type { FirebaseApp } from 'firebase/app';
import type { Auth } from 'firebase/auth';
import type { Firestore } from 'firebase/firestore';
import type { Functions } from 'firebase/functions';
import type { FirebaseStorage } from 'firebase/storage';

import * as firebaseConfig from '@/services/firebase-runtime/firebaseConfig';

export interface FirebaseConfigRuntimeAdapter {
  ready: Promise<unknown>;
  readyFirestore: Promise<unknown>;
  getApp: () => FirebaseApp;
  getOptionalApp: () => FirebaseApp | null;
  getAuth: () => Auth;
  getOptionalAuth: () => Auth | null;
  getDb: () => Firestore;
  getOptionalDb: () => Firestore | null;
  getFunctions: () => Promise<Functions>;
  getRegionalFunctions: (region: string) => Promise<Functions>;
  getStorage: () => Promise<FirebaseStorage>;
  activateAppCheck?: () => Promise<unknown>;
  whenAuthInitialized?: () => Promise<unknown>;
}

const resolveReadyPromise = (): Promise<unknown> =>
  'firebaseReady' in firebaseConfig
    ? (firebaseConfig as { firebaseReady: Promise<unknown> }).firebaseReady
    : Promise.resolve();

const resolveWhenAuthInitialized = (): Promise<unknown> => {
  const configNamespace = firebaseConfig as Record<string, unknown>;
  if (
    'whenFirebaseAuthInitialized' in configNamespace &&
    typeof configNamespace.whenFirebaseAuthInitialized === 'function'
  ) {
    return (configNamespace.whenFirebaseAuthInitialized as () => Promise<unknown>)();
  }
  return Promise.resolve();
};

const resolveActivateAppCheck = (): Promise<unknown> => {
  const configNamespace = firebaseConfig as Record<string, unknown>;
  if (
    'activateFirebaseAppCheckIfConfigured' in configNamespace &&
    typeof configNamespace.activateFirebaseAppCheckIfConfigured === 'function'
  ) {
    return (configNamespace.activateFirebaseAppCheckIfConfigured as () => Promise<unknown>)();
  }
  return Promise.resolve(null);
};

const resolveFirestoreReadyPromise = (): Promise<unknown> => {
  const configNamespace = firebaseConfig as Record<string, unknown>;
  if (
    'ensureFirestoreReady' in configNamespace &&
    typeof configNamespace.ensureFirestoreReady === 'function'
  ) {
    return (configNamespace.ensureFirestoreReady as () => Promise<unknown>)();
  }
  if ('firestoreReady' in configNamespace && configNamespace.firestoreReady instanceof Promise) {
    return configNamespace.firestoreReady;
  }
  return resolveReadyPromise();
};

export const createFirebaseConfigRuntimeAdapter = (
  overrides: Partial<FirebaseConfigRuntimeAdapter> = {}
): FirebaseConfigRuntimeAdapter => {
  const hasReadyFirestoreOverride = Object.prototype.hasOwnProperty.call(
    overrides,
    'readyFirestore'
  );
  const { readyFirestore: readyFirestoreOverride, ...restOverrides } = overrides;

  return {
    ready: resolveReadyPromise(),
    get readyFirestore() {
      return hasReadyFirestoreOverride
        ? (readyFirestoreOverride as Promise<unknown>)
        : resolveFirestoreReadyPromise();
    },
    getApp: () => {
      const app = (firebaseConfig as { app?: FirebaseApp }).app;
      if (!app) {
        throw new Error('Firebase app instance is not available yet.');
      }
      return app;
    },
    getOptionalApp: () =>
      'app' in firebaseConfig ? ((firebaseConfig as { app?: FirebaseApp }).app ?? null) : null,
    getAuth: () => {
      const auth = (firebaseConfig as { auth?: Auth }).auth;
      if (!auth) {
        throw new Error('Auth instance is not available yet.');
      }
      return auth;
    },
    getOptionalAuth: () =>
      'auth' in firebaseConfig ? ((firebaseConfig as { auth?: Auth }).auth ?? null) : null,
    getDb: () => {
      const db = (firebaseConfig as { db?: Firestore }).db;
      if (!db) {
        throw new Error('Firestore instance is not available yet.');
      }
      return db;
    },
    getOptionalDb: () =>
      'db' in firebaseConfig ? ((firebaseConfig as { db?: Firestore }).db ?? null) : null,
    getFunctions: () => firebaseConfig.getFunctionsInstance(),
    getRegionalFunctions: region => firebaseConfig.getRegionalFunctionsInstance(region),
    getStorage: () => firebaseConfig.getStorageInstance(),
    activateAppCheck: resolveActivateAppCheck,
    whenAuthInitialized: resolveWhenAuthInitialized,
    ...restOverrides,
  };
};

export const defaultFirebaseConfigRuntimeAdapter = createFirebaseConfigRuntimeAdapter();
