import type { Firestore } from 'firebase/firestore';
import { defaultFirestoreRuntime } from '@/services/firebase-runtime/firestoreRuntime';
import type { FirestoreRuntime } from '@/services/firebase-runtime/firestoreRuntime';

export interface FirestoreServiceRuntimePort {
  getDb: () => Firestore;
  ready: Promise<void>;
}

export const createFirestoreServiceRuntime = (
  runtime: FirestoreRuntime = defaultFirestoreRuntime
): FirestoreServiceRuntimePort => ({
  getDb: () => runtime.db,
  ready: runtime.ready as Promise<void>,
});

export const defaultFirestoreServiceRuntime: FirestoreServiceRuntimePort =
  createFirestoreServiceRuntime();
