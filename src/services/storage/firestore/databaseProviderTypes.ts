/**
 * Database Abstraction Types
 * Defines the contract for any database provider used in the system.
 */

export interface QueryConstraint {
  field: string;
  operator: '==' | '!=' | '>' | '>=' | '<' | '<=' | 'array-contains' | 'in' | 'array-contains-any';
  value: unknown;
}

export interface OrderByConstraint {
  field: string;
  direction: 'asc' | 'desc';
}

export interface QueryOptions {
  where?: QueryConstraint[];
  orderBy?: OrderByConstraint[];
  limit?: number;
  startAfter?: unknown;
  /** Force authoritative server read instead of allowing empty offline cache snapshots. */
  source?: 'default' | 'server';
}

export interface IDatabaseProvider {
  /** Get a single document by ID */
  getDoc<T>(collectionName: string, id: string): Promise<T | null>;

  /** Get multiple documents matching constraints */
  getDocs<T>(collectionName: string, options?: QueryOptions): Promise<T[]>;

  /** Count documents matching constraints without downloading document bodies */
  countDocs?(collectionName: string, options?: QueryOptions): Promise<number>;

  /** Set (create or overwrite) a document */
  setDoc<T>(
    collectionName: string,
    id: string,
    data: T,
    options?: { merge?: boolean }
  ): Promise<void>;

  /** Atomically overwrite a document only if its stored currentVersion has not advanced past expectedVersion */
  setDocIfVersionMatches?<T>(
    collectionName: string,
    id: string,
    data: T,
    expectedVersion: number
  ): Promise<void>;

  /** Update specific fields in a document */
  updateDoc(collectionName: string, id: string, data: Record<string, unknown>): Promise<void>;

  /** Delete a document */
  deleteDoc(collectionName: string, id: string): Promise<void>;

  /** Subscribe to real-time updates for a single document */
  subscribeDoc<T>(
    collectionName: string,
    id: string,
    callback: (data: T | null) => void,
    onError?: (error: Error) => void
  ): () => void;

  /** Subscribe to real-time updates for a query */
  subscribeQuery<T>(
    collectionName: string,
    options: QueryOptions,
    callback: (data: T[], confirmed?: boolean) => void,
    onError?: (error: Error) => void
  ): () => void;
}
