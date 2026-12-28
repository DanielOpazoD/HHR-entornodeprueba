import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getDocsFromServer,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  startAfter,
  setDoc,
  updateDoc,
  where,
  type getCountFromServer,
  type QuerySnapshot,
  type DocumentReference,
  type Firestore,
  type QueryConstraint as FirebaseQueryConstraint,
  type UpdateData,
  type WithFieldValue,
} from 'firebase/firestore';
import { IDatabaseProvider, QueryOptions } from './databaseProviderTypes';
import { ConcurrencyError } from '@/services/storage/syncErrorCatalog';

export interface FirestoreProviderApi {
  collection: typeof collection;
  deleteDoc: typeof deleteDoc;
  doc: typeof doc;
  getCountFromServer?: typeof getCountFromServer;
  getDoc: typeof getDoc;
  getDocs: typeof getDocs;
  getDocsFromServer?: typeof getDocsFromServer;
  limit: typeof limit;
  onSnapshot: typeof onSnapshot;
  orderBy: typeof orderBy;
  query: typeof query;
  runTransaction?: typeof runTransaction;
  setDoc: typeof setDoc;
  startAfter: typeof startAfter;
  updateDoc: typeof updateDoc;
  where: typeof where;
}

const defaultFirestoreProviderApi: FirestoreProviderApi = {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getDocsFromServer,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  setDoc,
  startAfter,
  updateDoc,
  where,
};

interface FirestoreProviderOptions {
  firestore?: Firestore;
  getFirestore?: () => Firestore;
  whenReady?: () => Promise<unknown>;
  api?: FirestoreProviderApi;
}

export class FirestoreProvider implements IDatabaseProvider {
  private readonly resolveFirestore: () => Firestore;
  private readonly whenReady?: () => Promise<unknown>;
  private readonly api: FirestoreProviderApi;

  constructor({
    firestore,
    getFirestore,
    whenReady,
    api = defaultFirestoreProviderApi,
  }: FirestoreProviderOptions) {
    const resolveFirestore = getFirestore ?? (firestore ? () => firestore : null);

    if (!resolveFirestore) {
      throw new Error('FirestoreProvider requires a firestore instance or getter.');
    }

    this.resolveFirestore = resolveFirestore;
    this.whenReady = whenReady;
    this.api = api;
  }

  private getFirestoreInstance(): Firestore {
    const instance = this.resolveFirestore();
    if (!instance) {
      throw new Error('Firestore instance is not available yet.');
    }
    return instance;
  }

  private tryResolveFirestoreInstance():
    { ok: true; firestore: Firestore } | { ok: false; error: Error } {
    try {
      return { ok: true, firestore: this.getFirestoreInstance() };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error : new Error(String(error)),
      };
    }
  }

  private async resolveFirestoreInstanceAsync(): Promise<Firestore> {
    const immediate = this.tryResolveFirestoreInstance();
    if (immediate.ok) {
      return immediate.firestore;
    }
    if (this.whenReady) {
      await this.whenReady();
      return this.getFirestoreInstance();
    }
    throw immediate.error;
  }

  async getDoc<T>(collectionName: string, id: string): Promise<T | null> {
    const firestore = await this.resolveFirestoreInstanceAsync();
    const docRef = this.api.doc(firestore, collectionName, id);
    const snapshot = await this.api.getDoc(docRef);
    return snapshot.exists() ? (snapshot.data() as T) : null;
  }

  async getDocs<T>(collectionName: string, options?: QueryOptions): Promise<T[]> {
    const firestore = await this.resolveFirestoreInstanceAsync();
    const constraints = this.buildConstraints(options);
    const collectionRef = this.api.collection(firestore, collectionName);
    const readDocs =
      options?.source === 'server'
        ? (this.api.getDocsFromServer ?? getDocsFromServer)
        : this.api.getDocs;
    const snapshot = await readDocs(this.api.query(collectionRef, ...constraints));
    if (options?.source === 'server' && snapshot.metadata?.fromCache) {
      throw new Error('Server read unavailable: Firestore returned cached results.');
    }
    return snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() }) as T);
  }

  async countDocs(collectionName: string, options?: QueryOptions): Promise<number> {
    const firestore = await this.resolveFirestoreInstanceAsync();
    const constraints = this.buildConstraints(options);
    const collectionRef = this.api.collection(firestore, collectionName);
    const readCount =
      this.api.getCountFromServer ?? (await import('firebase/firestore')).getCountFromServer;
    const snapshot = await readCount(this.api.query(collectionRef, ...constraints));
    return snapshot.data().count;
  }

  async setDoc<T>(
    collectionName: string,
    id: string,
    data: T,
    options?: { merge?: boolean }
  ): Promise<void> {
    const firestore = await this.resolveFirestoreInstanceAsync();
    const docRef = this.api.doc(firestore, collectionName, id) as DocumentReference<T>;

    if (options?.merge) {
      await this.api.setDoc(docRef, data as WithFieldValue<T>, { merge: true });
      return;
    }

    await this.api.setDoc(docRef, data as WithFieldValue<T>);
  }

  async setDocIfVersionMatches<T>(
    collectionName: string,
    id: string,
    data: T,
    expectedVersion: number
  ): Promise<void> {
    const firestore = await this.resolveFirestoreInstanceAsync();
    const docRef = this.api.doc(firestore, collectionName, id) as DocumentReference<T>;
    const executeTransaction = this.api.runTransaction ?? runTransaction;
    await executeTransaction(firestore, async transaction => {
      const snap = await transaction.get(docRef);
      if (snap.exists()) {
        const stored = snap.data() as Record<string, unknown> | undefined;
        const remoteVersion = Number(stored?.currentVersion);
        if (Number.isFinite(remoteVersion) && remoteVersion > expectedVersion) {
          throw new ConcurrencyError(
            'El documento fue actualizado en otro equipo o pestaña. Revisa los cambios remotos antes de volver a guardar.'
          );
        }
      }
      transaction.set(docRef, data as WithFieldValue<T>);
    });
  }

  async updateDoc(
    collectionName: string,
    id: string,
    data: Record<string, unknown>
  ): Promise<void> {
    const firestore = await this.resolveFirestoreInstanceAsync();
    const docRef = this.api.doc(firestore, collectionName, id);
    await this.api.updateDoc(docRef, data as UpdateData<Record<string, unknown>>);
  }

  async deleteDoc(collectionName: string, id: string): Promise<void> {
    const firestore = await this.resolveFirestoreInstanceAsync();
    const docRef = this.api.doc(firestore, collectionName, id);
    await this.api.deleteDoc(docRef);
  }

  private attachDeferredSubscription(
    attach: (firestore: Firestore) => () => void,
    onError?: (error: Error) => void
  ): () => void {
    const immediate = this.tryResolveFirestoreInstance();
    if (immediate.ok) {
      return attach(immediate.firestore);
    }

    if (!this.whenReady) {
      throw immediate.error;
    }

    let cancelled = false;
    let activeUnsubscribe: (() => void) | null = null;

    void this.whenReady().then(
      () => {
        if (cancelled) return;
        try {
          activeUnsubscribe = attach(this.getFirestoreInstance());
        } catch (error) {
          onError?.(error instanceof Error ? error : new Error(String(error)));
        }
      },
      error => {
        if (cancelled) return;
        onError?.(error instanceof Error ? error : new Error(String(error)));
      }
    );

    return () => {
      cancelled = true;
      activeUnsubscribe?.();
      activeUnsubscribe = null;
    };
  }

  subscribeDoc<T>(
    collectionName: string,
    id: string,
    callback: (data: T | null) => void,
    onError?: (error: Error) => void
  ): () => void {
    return this.attachDeferredSubscription(firestore => {
      const docRef = this.api.doc(firestore, collectionName, id);
      return this.api.onSnapshot(
        docRef,
        snapshot => {
          callback(snapshot.exists() ? (snapshot.data() as T) : null);
        },
        error => {
          onError?.(error);
        }
      );
    }, onError);
  }

  subscribeQuery<T>(
    collectionName: string,
    options: QueryOptions,
    callback: (data: T[], confirmed?: boolean) => void,
    onError?: (error: Error) => void
  ): () => void {
    return this.attachDeferredSubscription(firestore => {
      const constraints = this.buildConstraints(options);
      const collectionRef = this.api.collection(firestore, collectionName);
      const queryRef = this.api.query(collectionRef, ...constraints);
      const read = (snapshot: QuerySnapshot) =>
        snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() }) as T);
      if (!onError) return this.api.onSnapshot(queryRef, snapshot => callback(read(snapshot)));
      return this.api.onSnapshot(
        queryRef,
        { includeMetadataChanges: true },
        snapshot =>
          callback(
            read(snapshot),
            !snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites
          ),
        onError
      );
    }, onError);
  }

  private buildConstraints(options?: QueryOptions): FirebaseQueryConstraint[] {
    const constraints: FirebaseQueryConstraint[] = [];

    if (options?.where) {
      options.where.forEach(item => {
        constraints.push(this.api.where(item.field, item.operator, item.value));
      });
    }

    if (options?.orderBy) {
      options.orderBy.forEach(item => {
        constraints.push(this.api.orderBy(item.field, item.direction));
      });
    }

    if (options?.limit) {
      constraints.push(this.api.limit(options.limit));
    }

    if (options?.startAfter) {
      constraints.push(this.api.startAfter(options.startAfter));
    }

    return constraints;
  }
}
