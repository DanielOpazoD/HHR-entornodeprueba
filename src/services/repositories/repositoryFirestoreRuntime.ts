import type { Firestore } from 'firebase/firestore';
import { defaultFirestoreRuntime } from '@/services/firebase-runtime/firestoreRuntime';
import type { FirestoreRuntime } from '@/services/firebase-runtime/firestoreRuntime';

export const createRepositoryFirestoreRuntime = (
  runtime: Pick<FirestoreRuntime, 'db'> = defaultFirestoreRuntime
): RepositoryFirestoreRuntimePort => ({
  getDb: () => runtime.db,
});

export const defaultRepositoryFirestoreRuntime: RepositoryFirestoreRuntimePort =
  createRepositoryFirestoreRuntime();

export interface RepositoryFirestoreRuntimePort {
  getDb: () => Firestore;
}
