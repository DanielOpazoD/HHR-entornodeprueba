import { firestoreDb } from '@/services/storage/firestore';
import { getActiveHospitalId } from '@/constants/firestorePaths';
import type { ClinicalDocumentRecord } from '@/domain/clinical-documents/entities';
import {
  buildClinicalDocumentIntegrityHash,
  buildClinicalDocumentRenderedText,
} from '@/domain/clinical-documents/rendering';
import {
  hydrateClinicalDocumentRecord,
  normalizeClinicalDocumentForPersistence,
} from '@/domain/clinical-documents/compatibility';
import {
  formatClinicalDocumentContractIssues,
  parseClinicalDocumentRecord,
  safeParseClinicalDocumentRecord,
} from '@/domain/clinical-documents/runtimeContracts';
import { recordOperationalTelemetry } from '@/services/observability/operationalTelemetryRecorder';
import { isFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import { subscribeClinicalDocumentsByEpisodeKeys } from '@/services/repositories/clinicalDocumentRepositorySubscriptionSupport';
import { onSessionChange } from '@/services/session/sessionStorageTransition';

const getClinicalDocumentsCollectionPath = (hospitalId: string = getActiveHospitalId()): string =>
  `hospitals/${hospitalId}/clinicalDocuments`;

const EPISODE_KEY_QUERY_CHUNK_SIZE = 10;
const LOCAL_CLINICAL_DOCUMENTS_STORAGE_KEY = 'hhr_clinical_documents_local_v1';

type LocalClinicalDocumentsStore = Record<string, Record<string, ClinicalDocumentRecord>>;

let localClinicalDocumentsMemoryStore: LocalClinicalDocumentsStore = {};
const pendingLocalClinicalDocumentWrites = new Map<
  string,
  Map<string, ClinicalDocumentRecord | null>
>();
const localClinicalDocumentSubscribers = new Map<
  string,
  Set<(documents: ClinicalDocumentRecord[]) => void>
>();

onSessionChange(() => {
  localClinicalDocumentsMemoryStore = {};
  pendingLocalClinicalDocumentWrites.clear();
});

const sortDocuments = (documents: ClinicalDocumentRecord[]): ClinicalDocumentRecord[] =>
  [...documents].sort((left, right) => right.audit.updatedAt.localeCompare(left.audit.updatedAt));

const sanitizeForFirestore = <T>(value: T): T => {
  if (Array.isArray(value)) {
    return value.map(item => sanitizeForFirestore(item)).filter(item => item !== undefined) as T;
  }

  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, nested]) => nested !== undefined)
      .map(([key, nested]) => [key, sanitizeForFirestore(nested)]);
    return Object.fromEntries(entries) as T;
  }

  return value;
};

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

const writeLocalClinicalDocument = (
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

const readLocalHospitalDocuments = (hospitalId: string): ClinicalDocumentRecord[] =>
  Object.values(readLocalClinicalDocumentsStore()[hospitalId] ?? {});

const selectLocalEpisodeDocuments = (
  documents: ClinicalDocumentRecord[],
  episodeKeys: string[]
): ClinicalDocumentRecord[] => {
  // The date sort is stable. Equal timestamps retain the requested episode order.
  const byEpisode = new Map<string, ClinicalDocumentRecord[]>(episodeKeys.map(key => [key, []]));
  for (const document of documents) {
    byEpisode.get(document.episodeKey)?.push(document);
  }
  return normalizeReadDocuments(Array.from(byEpisode.values()).flat());
};

const subscribeLocalEpisodeDocuments = (
  episodeKeys: string[],
  callback: (documents: ClinicalDocumentRecord[]) => void,
  hospitalId: string
): (() => void) => {
  const emit = (documents: ClinicalDocumentRecord[]) =>
    callback(selectLocalEpisodeDocuments(documents, episodeKeys));
  const unsubscribes = episodeKeys.map(episodeKey => {
    const key = `${hospitalId}::${episodeKey}`;
    const subscribers = localClinicalDocumentSubscribers.get(key) ?? new Set();
    subscribers.add(emit);
    localClinicalDocumentSubscribers.set(key, subscribers);
    return () => {
      subscribers.delete(emit);
      if (subscribers.size === 0) localClinicalDocumentSubscribers.delete(key);
    };
  });
  emit(readLocalHospitalDocuments(hospitalId));
  return () => unsubscribes.forEach(unsubscribe => unsubscribe());
};

const notifyLocalClinicalDocumentSubscribers = (episodeKey: string, hospitalId: string): void => {
  const subscribers = localClinicalDocumentSubscribers.get(`${hospitalId}::${episodeKey}`);
  if (!subscribers || subscribers.size === 0) {
    return;
  }

  const documents = readLocalHospitalDocuments(hospitalId);
  subscribers.forEach(callback => callback(documents));
};

const persistLocalClinicalDocument = (
  record: ClinicalDocumentRecord,
  hospitalId: string
): ClinicalDocumentRecord => {
  writeLocalClinicalDocument(hospitalId, record.id, record);
  notifyLocalClinicalDocumentSubscribers(record.episodeKey, hospitalId);
  return record;
};

const deleteLocalClinicalDocument = (documentId: string, hospitalId: string): void => {
  const store = readLocalClinicalDocumentsStore();
  const hospitalDocuments = store[hospitalId] || {};
  const document = hospitalDocuments[documentId];
  if (!document) {
    if (pendingLocalClinicalDocumentWrites.get(hospitalId)?.has(documentId)) {
      writeLocalClinicalDocument(hospitalId, documentId, null);
    }
    return;
  }

  writeLocalClinicalDocument(hospitalId, documentId, null);
  notifyLocalClinicalDocumentSubscribers(document.episodeKey, hospitalId);
};

const enrichRecord = (record: ClinicalDocumentRecord): ClinicalDocumentRecord => {
  const hydrated = parseClinicalDocumentRecord(normalizeClinicalDocumentForPersistence(record));
  const renderedText = buildClinicalDocumentRenderedText(hydrated);
  return {
    ...hydrated,
    renderedText,
    integrityHash: buildClinicalDocumentIntegrityHash(hydrated),
  };
};

const validateReadRecord = (record: ClinicalDocumentRecord): ClinicalDocumentRecord | null => {
  const parsed = safeParseClinicalDocumentRecord(hydrateClinicalDocumentRecord(record));
  if (!parsed.success) {
    recordOperationalTelemetry({
      category: 'clinical_document',
      status: 'failed',
      operation: 'clinical_document_repository_invalid_read_record',
      issues: formatClinicalDocumentContractIssues(parsed.error.issues),
      context: { documentId: record.id, documentType: record.documentType },
    });
    return null;
  }

  return parsed.data;
};

const normalizeReadDocuments = (documents: ClinicalDocumentRecord[]): ClinicalDocumentRecord[] =>
  normalizeClinicalDocumentReadRecords(documents, validateReadRecord, sortDocuments);

export const ClinicalDocumentRepository = {
  async listByEpisode(
    episodeKey: string,
    hospitalId: string = getActiveHospitalId()
  ): Promise<ClinicalDocumentRecord[]> {
    if (!isFirestoreEnabled()) {
      return selectLocalEpisodeDocuments(readLocalHospitalDocuments(hospitalId), [episodeKey]);
    }

    const documents = await firestoreDb.getDocs<ClinicalDocumentRecord>(
      getClinicalDocumentsCollectionPath(hospitalId),
      {
        where: [{ field: 'episodeKey', operator: '==', value: episodeKey }],
      }
    );
    return normalizeReadDocuments(documents);
  },

  async listByEpisodeKeys(
    episodeKeys: string[],
    hospitalId: string = getActiveHospitalId()
  ): Promise<ClinicalDocumentRecord[]> {
    const sanitizedEpisodeKeys = normalizeEpisodeKeys(episodeKeys);
    if (sanitizedEpisodeKeys.length === 0) {
      return [];
    }
    if (!isFirestoreEnabled()) {
      return selectLocalEpisodeDocuments(
        readLocalHospitalDocuments(hospitalId),
        sanitizedEpisodeKeys
      );
    }

    const chunks = chunkArray(sanitizedEpisodeKeys, EPISODE_KEY_QUERY_CHUNK_SIZE);
    const chunkedResults = await Promise.all(
      chunks.map(chunk =>
        firestoreDb.getDocs<ClinicalDocumentRecord>(
          getClinicalDocumentsCollectionPath(hospitalId),
          {
            where: [{ field: 'episodeKey', operator: 'in', value: chunk }],
          }
        )
      )
    );

    return normalizeReadDocuments(chunkedResults.flat());
  },

  async countByEpisodeKeys(
    episodeKeys: string[],
    hospitalId: string = getActiveHospitalId()
  ): Promise<Record<string, number>> {
    const sanitizedEpisodeKeys = normalizeEpisodeKeys(episodeKeys);
    if (sanitizedEpisodeKeys.length === 0) {
      return {};
    }
    if (!isFirestoreEnabled()) {
      const localDocs = readLocalHospitalDocuments(hospitalId);
      const counts: Record<string, number> = Object.fromEntries(
        sanitizedEpisodeKeys.map(key => [key, 0])
      );
      for (const document of localDocs) {
        if (document.status === 'archived') continue;
        if (Object.prototype.hasOwnProperty.call(counts, document.episodeKey)) {
          counts[document.episodeKey] = (counts[document.episodeKey] ?? 0) + 1;
        }
      }
      return counts;
    }

    const countDocs = firestoreDb.countDocs?.bind(firestoreDb);
    if (!countDocs) {
      throw new Error('Firestore provider does not support countDocs aggregation.');
    }
    const collectionPath = getClinicalDocumentsCollectionPath(hospitalId);
    const entries = await Promise.all(
      sanitizedEpisodeKeys.map(async episodeKey => {
        const count = await countDocs(collectionPath, {
          where: [{ field: 'episodeKey', operator: '==', value: episodeKey }],
        });
        return [episodeKey, count] as const;
      })
    );
    return Object.fromEntries(entries);
  },

  async get(
    documentId: string,
    hospitalId: string = getActiveHospitalId()
  ): Promise<ClinicalDocumentRecord | null> {
    if (!isFirestoreEnabled()) {
      const document = readLocalClinicalDocumentsStore()[hospitalId]?.[documentId];
      return document ? validateReadRecord(document) : null;
    }

    const document = await firestoreDb.getDoc<ClinicalDocumentRecord>(
      getClinicalDocumentsCollectionPath(hospitalId),
      documentId
    );
    return document ? validateReadRecord(document) : null;
  },

  async createDraft(
    record: ClinicalDocumentRecord,
    hospitalId: string = getActiveHospitalId()
  ): Promise<ClinicalDocumentRecord> {
    const enriched = sanitizeForFirestore(enrichRecord(record));
    if (!isFirestoreEnabled()) {
      return persistLocalClinicalDocument(enriched, hospitalId);
    }

    await firestoreDb.setDoc(getClinicalDocumentsCollectionPath(hospitalId), record.id, enriched);
    return enriched;
  },

  async saveDraft(
    record: ClinicalDocumentRecord,
    hospitalId: string = getActiveHospitalId()
  ): Promise<ClinicalDocumentRecord> {
    const enriched = sanitizeForFirestore(enrichRecord(record));
    if (!isFirestoreEnabled()) {
      return persistLocalClinicalDocument(enriched, hospitalId);
    }

    // Persist the full validated record so clearing optional fields (e.g. annexContent,
    // ieehDraft) removes them in Firestore rather than letting merge:true resurrect stale values.
    await firestoreDb.setDoc(getClinicalDocumentsCollectionPath(hospitalId), record.id, enriched);
    return enriched;
  },

  async archive(
    documentId: string,
    patch: Pick<ClinicalDocumentRecord, 'status' | 'audit'>,
    hospitalId: string = getActiveHospitalId()
  ): Promise<void> {
    if (!isFirestoreEnabled()) {
      return;
    }

    await firestoreDb.updateDoc(getClinicalDocumentsCollectionPath(hospitalId), documentId, {
      status: patch.status,
      audit: patch.audit,
      isActiveEpisodeDocument: false,
    });
  },

  subscribeByEpisode(
    episodeKey: string,
    callback: (documents: ClinicalDocumentRecord[]) => void,
    hospitalId: string = getActiveHospitalId()
  ): () => void {
    if (!isFirestoreEnabled()) {
      return subscribeLocalEpisodeDocuments([episodeKey], callback, hospitalId);
    }

    return firestoreDb.subscribeQuery<ClinicalDocumentRecord>(
      getClinicalDocumentsCollectionPath(hospitalId),
      { where: [{ field: 'episodeKey', operator: '==', value: episodeKey }] },
      docs => callback(normalizeReadDocuments(docs))
    );
  },

  subscribeByEpisodeKeys(
    episodeKeys: string[],
    callback: (documents: ClinicalDocumentRecord[], confirmed?: boolean) => void,
    hospitalId: string = getActiveHospitalId(),
    onError?: (error: Error) => void
  ): () => void {
    return subscribeClinicalDocumentsByEpisodeKeys({
      episodeKeys,
      callback,
      onError,
      hospitalId,
      firestoreEnabled: isFirestoreEnabled(),
      collectionPath: getClinicalDocumentsCollectionPath(hospitalId),
      chunkSize: EPISODE_KEY_QUERY_CHUNK_SIZE,
      normalizeEpisodeKeys,
      chunkArray,
      subscribeLocalEpisodeDocuments,
      normalizeReadDocuments,
      subscribeQuery: firestoreDb.subscribeQuery.bind(firestoreDb),
    });
  },

  async delete(documentId: string, hospitalId: string = getActiveHospitalId()): Promise<void> {
    if (!isFirestoreEnabled()) {
      deleteLocalClinicalDocument(documentId, hospitalId);
      return;
    }

    await firestoreDb.deleteDoc(getClinicalDocumentsCollectionPath(hospitalId), documentId);
  },
};

export const chunkArray = <T>(values: T[], size: number): T[][] => {
  if (size <= 0) return [values];
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
};

export const normalizeEpisodeKeys = (episodeKeys: string[]): string[] =>
  Array.from(
    new Set(
      episodeKeys.map(episodeKey => episodeKey.trim()).filter(episodeKey => episodeKey.length > 0)
    )
  );

const deduplicateDocuments = (
  documents: ClinicalDocumentRecord[]
): Map<string, ClinicalDocumentRecord> => {
  const deduplicated = new Map<string, ClinicalDocumentRecord>();
  documents.forEach(document => {
    const key = document.id || `${document.episodeKey}-${document.audit?.updatedAt || ''}`;
    deduplicated.set(key, document);
  });
  return deduplicated;
};

export const normalizeClinicalDocumentReadRecords = (
  documents: ClinicalDocumentRecord[],
  validateReadRecord: (record: ClinicalDocumentRecord) => ClinicalDocumentRecord | null,
  sortDocuments: (documents: ClinicalDocumentRecord[]) => ClinicalDocumentRecord[]
): ClinicalDocumentRecord[] =>
  sortDocuments(
    Array.from(deduplicateDocuments(documents).values())
      .map(document => validateReadRecord(document))
      .filter((document): document is ClinicalDocumentRecord => Boolean(document))
  );
