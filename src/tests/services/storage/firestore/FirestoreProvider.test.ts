import { describe, expect, it, vi } from 'vitest';
import {
  FirestoreProvider,
  type FirestoreProviderApi,
} from '@/services/storage/firestore/FirestoreProvider';

const buildApi = () => {
  const collectionMock = vi.fn(() => 'collection-ref');
  const deleteDocMock = vi.fn().mockResolvedValue(undefined);
  const docMock = vi.fn((_firestore: unknown, collectionName?: string, id?: string) => {
    return `${collectionName}/${id}`;
  });
  const getDocMock = vi.fn();
  const getDocsMock = vi.fn();
  const getDocsFromServerMock = vi.fn();
  const limitMock = vi.fn(value => `limit:${value}`);
  const onSnapshotMock = vi.fn((_target: unknown, callback: (value: unknown) => void) => {
    callback({
      docs: [{ id: 'doc-1', data: () => ({ title: 'Recordatorio' }) }],
    });
    return vi.fn();
  });
  const orderByMock = vi.fn((field, direction) => `orderBy:${field}:${direction}`);
  const queryMock = vi.fn((_collectionRef, ...constraints) => constraints);
  const setDocMock = vi.fn().mockResolvedValue(undefined);
  const startAfterMock = vi.fn(value => `startAfter:${String(value)}`);
  const updateDocMock = vi.fn().mockResolvedValue(undefined);
  const whereMock = vi.fn(
    (field, operator, value) => `where:${field}:${operator}:${String(value)}`
  );

  const api = {
    collection: collectionMock,
    deleteDoc: deleteDocMock,
    doc: docMock,
    getDoc: getDocMock,
    getDocs: getDocsMock,
    getDocsFromServer: getDocsFromServerMock,
    limit: limitMock,
    onSnapshot: onSnapshotMock,
    orderBy: orderByMock,
    query: queryMock,
    setDoc: setDocMock,
    startAfter: startAfterMock,
    updateDoc: updateDocMock,
    where: whereMock,
  } as unknown as FirestoreProviderApi;

  return {
    api,
    collectionMock,
    deleteDocMock,
    docMock,
    getDocMock,
    getDocsMock,
    getDocsFromServerMock,
    limitMock,
    onSnapshotMock,
    orderByMock,
    queryMock,
    setDocMock,
    startAfterMock,
    updateDocMock,
    whereMock,
  };
};

describe('FirestoreProvider', () => {
  it('uses injected firestore/api dependencies to read lists', async () => {
    const {
      api,
      collectionMock,
      getDocsMock,
      limitMock,
      orderByMock,
      queryMock,
      startAfterMock,
      whereMock,
    } = buildApi();
    getDocsMock.mockResolvedValue({
      docs: [{ id: 'doc-1', data: () => ({ title: 'Recordatorio' }) }],
    });

    const provider = new FirestoreProvider({
      firestore: {} as never,
      api,
    });

    const result = await provider.getDocs<{ id: string; title: string }>('reminders', {
      where: [{ field: 'active', operator: '==', value: true }],
      orderBy: [{ field: 'createdAt', direction: 'desc' }],
      limit: 10,
      startAfter: 'cursor',
    });

    expect(result).toEqual([{ id: 'doc-1', title: 'Recordatorio' }]);
    expect(collectionMock).toHaveBeenCalled();
    expect(whereMock).toHaveBeenCalledWith('active', '==', true);
    expect(orderByMock).toHaveBeenCalledWith('createdAt', 'desc');
    expect(limitMock).toHaveBeenCalledWith(10);
    expect(startAfterMock).toHaveBeenCalledWith('cursor');
    expect(queryMock).toHaveBeenCalled();
  });

  it('maps realtime query snapshots into typed records', () => {
    const { api } = buildApi();
    const provider = new FirestoreProvider({
      firestore: {} as never,
      api,
    });
    const callback = vi.fn();

    provider.subscribeQuery('reminders', { limit: 1 }, callback);

    expect(callback).toHaveBeenCalledWith([{ id: 'doc-1', title: 'Recordatorio' }]);
  });

  it('resolves firestore lazily through the injected getter', async () => {
    const { api, collectionMock, docMock, getDocsMock, getDocMock } = buildApi();
    getDocsMock.mockResolvedValue({ docs: [] });
    getDocMock.mockResolvedValue({
      exists: () => false,
    });
    const firestoreRef = { current: undefined as unknown };
    const provider = new FirestoreProvider({
      getFirestore: () => firestoreRef.current as never,
      api,
    });

    firestoreRef.current = { instance: 'live-firestore' };

    await provider.getDocs('reminders');
    await provider.getDoc('reminders', 'doc-1');

    expect(collectionMock).toHaveBeenCalledWith(firestoreRef.current, 'reminders');
    expect(docMock).toHaveBeenCalledWith(firestoreRef.current, 'reminders', 'doc-1');
  });

  it('uses getDocsFromServer and rejects cached snapshots when source is server', async () => {
    const { api, getDocsMock, getDocsFromServerMock } = buildApi();
    const provider = new FirestoreProvider({
      firestore: {} as never,
      api,
    });

    getDocsFromServerMock.mockResolvedValueOnce({
      metadata: { fromCache: false },
      docs: [{ id: 'rec-1', data: () => ({ reportingSpecialty: 'Cirugía' }) }],
    });

    const verified = await provider.getDocs<{ id: string; reportingSpecialty: string }>(
      'hospitals/hanga_roa/analyticsSpecialtyReclassifications',
      { source: 'server' }
    );

    expect(verified).toEqual([{ id: 'rec-1', reportingSpecialty: 'Cirugía' }]);
    expect(getDocsFromServerMock).toHaveBeenCalledTimes(1);
    expect(getDocsMock).not.toHaveBeenCalled();

    getDocsFromServerMock.mockResolvedValueOnce({
      metadata: { fromCache: true },
      docs: [],
    });

    await expect(
      provider.getDocs('hospitals/hanga_roa/analyticsSpecialtyReclassifications', {
        source: 'server',
      })
    ).rejects.toThrow(/cached results/i);
  });

  it('awaits lazy Firestore readiness for async reads and deferred subscriptions', async () => {
    const { api, collectionMock, getDocsMock, onSnapshotMock } = buildApi();
    getDocsMock.mockResolvedValue({
      docs: [{ id: 'doc-ready', data: () => ({ title: 'Listo' }) }],
    });

    let liveFirestore: unknown = null;
    let resolveReady!: () => void;
    const ready = new Promise<void>(resolve => {
      resolveReady = resolve;
    });
    const provider = new FirestoreProvider({
      getFirestore: () => {
        if (!liveFirestore) {
          throw new Error('Firestore instance is not available yet.');
        }
        return liveFirestore as never;
      },
      whenReady: () => ready,
      api,
    });

    const docsPromise = provider.getDocs('clinicalDocuments');
    const callback = vi.fn();
    const unsubscribe = provider.subscribeQuery('clinicalDocuments', { limit: 5 }, callback);

    expect(collectionMock).not.toHaveBeenCalled();
    expect(onSnapshotMock).not.toHaveBeenCalled();

    liveFirestore = { instance: 'ready-db' };
    resolveReady();

    await expect(docsPromise).resolves.toEqual([{ id: 'doc-ready', title: 'Listo' }]);
    expect(callback).toHaveBeenCalledWith([{ id: 'doc-1', title: 'Recordatorio' }]);
    unsubscribe();
  });

  it('honors early unsubscribe and forwards readiness errors on deferred subscriptions', async () => {
    const { api, onSnapshotMock } = buildApi();
    let resolveReady!: () => void;
    const ready = new Promise<void>(resolve => {
      resolveReady = resolve;
    });
    const provider = new FirestoreProvider({
      getFirestore: () => {
        throw new Error('Firestore instance is not available yet.');
      },
      whenReady: () => ready,
      api,
    });

    const callback = vi.fn();
    const unsubscribe = provider.subscribeQuery('clinicalDocuments', {}, callback);
    unsubscribe();
    resolveReady();
    await Promise.resolve();
    expect(onSnapshotMock).not.toHaveBeenCalled();

    const onError = vi.fn();
    const failingProvider = new FirestoreProvider({
      getFirestore: () => {
        throw new Error('Firestore instance is not available yet.');
      },
      whenReady: () => Promise.reject(new Error('boot failed')),
      api,
    });
    failingProvider.subscribeQuery('clinicalDocuments', {}, vi.fn(), onError);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'boot failed' }));
  });

  it('rejects setDocIfVersionMatches with ConcurrencyError when remote currentVersion is newer', async () => {
    const { api } = buildApi();
    const transactionSet = vi.fn();
    const transactionGet = vi.fn();
    const runTransactionMock = vi.fn(
      async (_firestore: unknown, callback: (tx: unknown) => Promise<void>) => {
        await callback({ get: transactionGet, set: transactionSet });
      }
    );
    const provider = new FirestoreProvider({
      firestore: {} as never,
      api: {
        ...api,
        runTransaction: runTransactionMock as unknown as FirestoreProviderApi['runTransaction'],
      },
    });

    transactionGet.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ currentVersion: 4 }),
    });

    await expect(
      provider.setDocIfVersionMatches('clinicalDocuments', 'doc-1', { currentVersion: 4 }, 3)
    ).rejects.toThrow(/actualizado en otro equipo/i);
    expect(transactionSet).not.toHaveBeenCalled();

    transactionGet.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ currentVersion: 3 }),
    });

    await provider.setDocIfVersionMatches('clinicalDocuments', 'doc-1', { currentVersion: 4 }, 3);
    expect(transactionSet).toHaveBeenCalledWith('clinicalDocuments/doc-1', { currentVersion: 4 });
  });
});
