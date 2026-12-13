import type { ClinicalDocumentRecord } from '@/domain/clinical-documents/entities';
import { onSessionChange } from '@/services/session/sessionStorageTransition';
import { firestoreDb } from '@/services/storage/firestore/firestoreDatabaseProvider';
import { isFirestoreEnabled } from '@/services/repositories/repositoryConfig';

export const getClinicalDocumentsCollectionPath = (hospitalId: string): string =>
  `hospitals/${hospitalId}/clinicalDocuments`;

const LOCAL_CLINICAL_DOCUMENTS_STORAGE_KEY = 'hhr_clinical_documents_local_v1';

type LocalClinicalDocumentsStore = Record<string, Record<string, ClinicalDocumentRecord>>;

let localClinicalDocumentsMemoryStore: LocalClinicalDocumentsStore = {};
const pendingLocalClinicalDocumentWrites = new Map<
  string,
  Map<string, ClinicalDocumentRecord | null>
>();
onSessionChange(() => {
  localClinicalDocumentsMemoryStore = {};
  pendingLocalClinicalDocumentWrites.clear();
});

const getBrowserStorage = (): Storage | null => {
  try {
    return typeof globalThis.localStorage === 'undefined' ? null : globalThis.localStorage;
  } catch {
    // empty-on-failure-allow optional-capability: Storage access unavailable; retain the memory snapshot and pending edits.
    return null;
  }
};

const readLocalClinicalDocumentsStore = (): LocalClinicalDocumentsStore => {
  let store = localClinicalDocumentsMemoryStore;
  try {
    const storage = getBrowserStorage();
    if (storage) {
      const raw = storage.getItem(LOCAL_CLINICAL_DOCUMENTS_STORAGE_KEY);
      store = raw ? (JSON.parse(raw) as LocalClinicalDocumentsStore) : {};
    }
  } catch {
    // Retain the last readable snapshot when browser storage is inaccessible.
  }
  const merged: LocalClinicalDocumentsStore = Object.create(null);
  for (const [hospitalId, documents] of Object.entries(store)) {
    merged[hospitalId] = Object.assign(Object.create(null), documents);
  }
  for (const [hospitalId, writes] of pendingLocalClinicalDocumentWrites) {
    const documents: Record<string, ClinicalDocumentRecord> = Object.assign(
      Object.create(null),
      merged[hospitalId]
    );
    for (const [id, document] of writes) {
      if (document) documents[id] = document;
      else delete documents[id];
    }
    merged[hospitalId] = documents;
  }
  localClinicalDocumentsMemoryStore = merged;
  return merged;
};

export const writeLocalClinicalDocument = (
  hospitalId: string,
  documentId: string,
  document: ClinicalDocumentRecord | null
): void => {
  const writes = pendingLocalClinicalDocumentWrites.get(hospitalId) ?? new Map();
  writes.set(documentId, document);
  pendingLocalClinicalDocumentWrites.set(hospitalId, writes);
  // Overlay only this session's changes on the latest snapshot, preserving other tabs' records.
  const store = readLocalClinicalDocumentsStore();
  const storage = getBrowserStorage();
  if (!storage) return;
  try {
    storage.setItem(LOCAL_CLINICAL_DOCUMENTS_STORAGE_KEY, JSON.stringify(store));
    pendingLocalClinicalDocumentWrites.clear();
  } catch {
    // Keep edits and deletion tombstones until a later write successfully persists them.
  }
};

export const readLocalClinicalDocument = (documentId: string, hospitalId: string) =>
  readLocalClinicalDocumentsStore()[hospitalId]?.[documentId];

export const deleteLocalClinicalDocument = (
  documentId: string,
  hospitalId: string
): ClinicalDocumentRecord | undefined => {
  const document = readLocalClinicalDocument(documentId, hospitalId);
  if (document || pendingLocalClinicalDocumentWrites.get(hospitalId)?.has(documentId)) {
    writeLocalClinicalDocument(hospitalId, documentId, null);
  }
  return document;
};

export const readLocalHospitalDocuments = (hospitalId: string): ClinicalDocumentRecord[] =>
  Object.values(readLocalClinicalDocumentsStore()[hospitalId] ?? {});

// The census only needs a number. Keep rendering and document validation out of this path.
export const countClinicalDocuments = async (
  episodeKey: string,
  hospitalId: string
): Promise<number> => {
  const key = episodeKey.trim();
  if (!key) return 0;
  if (!isFirestoreEnabled()) {
    return readLocalHospitalDocuments(hospitalId).filter(
      document => document.episodeKey === key && document.status !== 'archived'
    ).length;
  }
  if (!firestoreDb.countDocs)
    throw new Error('Firestore provider does not support countDocs aggregation.');
  return firestoreDb.countDocs(getClinicalDocumentsCollectionPath(hospitalId), {
    where: [
      { field: 'episodeKey', operator: '==', value: key },
      { field: 'status', operator: '!=', value: 'archived' },
    ],
  });
};
