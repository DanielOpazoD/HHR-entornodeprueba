import type { Auth } from 'firebase/auth';
import type { FirebaseStorage } from 'firebase/storage';
import {
  defaultFirebaseConfigRuntimeAdapter,
  type FirebaseConfigRuntimeAdapter,
} from '@/services/firebase-runtime/firebaseConfigRuntimeAdapter';

export interface StorageRuntime {
  auth: Auth;
  ready: Promise<unknown>;
  getStorage: () => Promise<FirebaseStorage>;
}

export const createStorageRuntime = (
  adapter: FirebaseConfigRuntimeAdapter = defaultFirebaseConfigRuntimeAdapter
): StorageRuntime => ({
  get auth() {
    return adapter.getAuth();
  },
  ready: adapter.ready,
  getStorage: () => adapter.getStorage(),
});

export const defaultStorageRuntime: StorageRuntime = createStorageRuntime();
