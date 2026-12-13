import { FirestoreProvider } from './FirestoreProvider';
import type { IDatabaseProvider } from './databaseProviderTypes';
import { defaultFirestoreServiceRuntime } from '@/services/storage/firestore/firestoreServiceRuntime';
import type { FirestoreServiceRuntimePort } from '@/services/storage/firestore/firestoreServiceRuntime';

/**
 * Canonical Firestore-backed database provider for repository-style services.
 */
export const createFirestoreDatabaseProvider = (
  runtime: FirestoreServiceRuntimePort = defaultFirestoreServiceRuntime
): IDatabaseProvider =>
  new FirestoreProvider({
    getFirestore: () => runtime.getDb(),
    whenReady: () => runtime.ready,
  });

export const firestoreDb: IDatabaseProvider = createFirestoreDatabaseProvider();

export type {
  IDatabaseProvider,
  OrderByConstraint,
  QueryConstraint,
  QueryOptions,
} from './databaseProviderTypes';
