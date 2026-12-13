import type { Firestore } from 'firebase/firestore';
import {
  defaultFirebaseConfigRuntimeAdapter,
  type FirebaseConfigRuntimeAdapter,
} from '@/services/firebase-runtime/firebaseConfigRuntimeAdapter';

export interface FirestoreReadyRuntimePort {
  ready?: Promise<void>;
}

export interface FirestoreServiceRuntimePort {
  getDb: () => Firestore;
  ready: Promise<void>;
}

export const createFirestoreServiceRuntime = (
  adapter: Pick<
    FirebaseConfigRuntimeAdapter,
    'getDb' | 'readyFirestore'
  > = defaultFirebaseConfigRuntimeAdapter
): FirestoreServiceRuntimePort => ({
  getDb: () => adapter.getDb(),
  get ready() {
    return adapter.readyFirestore as Promise<void>;
  },
});

export const defaultFirestoreServiceRuntime: FirestoreServiceRuntimePort =
  createFirestoreServiceRuntime();

export const ensureFirestoreRuntimeReady = async (
  runtime: FirestoreReadyRuntimePort
): Promise<void> => {
  const ready = runtime.ready;
  if (ready) await ready;
};

export const runWithFirestoreRuntime = async <TRuntime extends FirestoreReadyRuntimePort, TResult>(
  runtime: TRuntime,
  operation: () => Promise<TResult>
): Promise<TResult> => {
  await ensureFirestoreRuntimeReady(runtime);
  return operation();
};
