import { firestoreDb } from '@/services/storage/firestore';
import { getActiveHospitalId } from '@/constants/firestorePaths';
import type { ClinicalDocumentRecord } from '@/domain/clinical-documents/entities';
import {
  renderClinicalDocument,
  stripClinicalDocumentHtmlToText,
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
import { stripUndefinedValues } from '@/utils/recordGuards';
import { repositoryValidationLogger } from './repositoryLoggers';
import {
  deleteLocalClinicalDocument,
  getClinicalDocumentsCollectionPath,
  readLocalClinicalDocument,
  readLocalHospitalDocuments,
  writeLocalClinicalDocument,
} from './clinicalDocumentStore';

const EPISODE_KEY_QUERY_CHUNK_SIZE = 10;
const localClinicalDocumentSubscribers = new Map<
  string,
  Set<(documents: ClinicalDocumentRecord[]) => void>
>();

const sortDocuments = (documents: ClinicalDocumentRecord[]): ClinicalDocumentRecord[] =>
  [...documents].sort((left, right) => right.audit.updatedAt.localeCompare(left.audit.updatedAt));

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

const stripClinicalDocumentHtmlInRuntime = (value: string): string => {
  if (!value.trim()) {
    return '';
  }
  if (typeof document === 'undefined') {
    return stripClinicalDocumentHtmlToText(value);
  }
  const template = document.createElement('template');
  template.innerHTML = value;
  return (
    (template.content.textContent || '').replace(/\n{3,}/g, '\n\n').trim() ||
    stripClinicalDocumentHtmlToText(value)
  );
};

const enrichRecord = (record: ClinicalDocumentRecord): ClinicalDocumentRecord => {
  const hydrated = parseClinicalDocumentRecord(normalizeClinicalDocumentForPersistence(record));
  return { ...hydrated, ...renderClinicalDocument(hydrated, stripClinicalDocumentHtmlInRuntime) };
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

  async get(
    documentId: string,
    hospitalId: string = getActiveHospitalId()
  ): Promise<ClinicalDocumentRecord | null> {
    if (!isFirestoreEnabled()) {
      const document = readLocalClinicalDocument(documentId, hospitalId);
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
    const enriched = stripUndefinedValues(enrichRecord(record));
    if (!isFirestoreEnabled()) {
      return persistLocalClinicalDocument(enriched, hospitalId);
    }

    await firestoreDb.setDoc(getClinicalDocumentsCollectionPath(hospitalId), record.id, enriched);
    return enriched;
  },

  async saveDraft(
    record: ClinicalDocumentRecord,
    hospitalId: string = getActiveHospitalId(),
    expectedVersion?: number
  ): Promise<ClinicalDocumentRecord> {
    const enriched = stripUndefinedValues(enrichRecord(record));
    if (!isFirestoreEnabled()) {
      return persistLocalClinicalDocument(enriched, hospitalId);
    }

    // Persist the full validated record so clearing optional fields (e.g. annexContent,
    // ieehDraft) removes them in Firestore rather than letting merge:true resurrect stale values.
    const collectionPath = getClinicalDocumentsCollectionPath(hospitalId);
    if (
      typeof expectedVersion === 'number' &&
      typeof firestoreDb.setDocIfVersionMatches === 'function'
    ) {
      await firestoreDb.setDocIfVersionMatches(
        collectionPath,
        record.id,
        enriched,
        expectedVersion
      );
    } else {
      await firestoreDb.setDoc(collectionPath, record.id, enriched);
    }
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
    const keys = [...new Set(episodeKeys.map(key => key.trim()).filter(Boolean))];
    if (!keys.length) {
      callback([]);
      return () => undefined;
    }
    if (!isFirestoreEnabled()) return subscribeLocalEpisodeDocuments(keys, callback, hospitalId);

    const chunks: string[][] = [];
    for (let i = 0; i < keys.length; i += EPISODE_KEY_QUERY_CHUNK_SIZE) {
      chunks.push(keys.slice(i, i + EPISODE_KEY_QUERY_CHUNK_SIZE));
    }
    const documents = new Map<number, ClinicalDocumentRecord[]>();
    const confirmedChunks = new Set<number>();
    let failed = false;
    // FirestoreProvider includes cache and pending-write metadata when given an error handler.
    const fail = (error: Error) => {
      if (failed) return;
      failed = true;
      if (onError) onError(error);
      else
        repositoryValidationLogger.warn('No se pudo actualizar la lista de documentos clínicos.');
    };
    const unsubscribes = chunks.map((chunk, index) =>
      firestoreDb.subscribeQuery<ClinicalDocumentRecord>(
        getClinicalDocumentsCollectionPath(hospitalId),
        { where: [{ field: 'episodeKey', operator: 'in', value: chunk }] },
        (docs, confirmed) => {
          if (failed) return;
          documents.set(index, docs);
          if (confirmed) confirmedChunks.add(index);
          else confirmedChunks.delete(index);
          callback(
            normalizeReadDocuments([...documents.values()].flat()),
            confirmedChunks.size === chunks.length
          );
        },
        fail
      )
    );
    return () => unsubscribes.forEach(unsubscribe => unsubscribe());
  },

  async delete(documentId: string, hospitalId: string = getActiveHospitalId()): Promise<void> {
    if (!isFirestoreEnabled()) {
      const removed = deleteLocalClinicalDocument(documentId, hospitalId);
      if (removed) notifyLocalClinicalDocumentSubscribers(removed.episodeKey, hospitalId);
      return;
    }

    await firestoreDb.deleteDoc(getClinicalDocumentsCollectionPath(hospitalId), documentId);
  },
};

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
