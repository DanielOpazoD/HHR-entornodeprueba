import { createLocalStorageSyncStore } from '@/utils/localStorageStore';
import { getSettingsDocPath, SETTINGS_DOCS } from '@/constants/firestorePaths';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { isAdminAppRole } from '@/shared/access/operationalAccessPolicy';
import {
  decodeDocuments,
  EMPTY_DOCUMENTS,
  isUploadedId,
  MAX_DOCUMENT_SIZE,
  validTitle,
  type LibraryDocuments,
  type UploadedDocument,
} from '../domain/libraryDocuments';
import { CLINICAL_LIBRARY_ENTRIES } from '../domain/libraryCatalog';
import {
  canReadClinicalLibraryVisibility,
  isSyntheticStoreEnabled,
  loadFirestoreStore,
  resolveLibraryVisibilityProjectId,
  type ClinicalLibraryVisibilityActor,
} from './libraryVisibilityService';

// Only confirmed catalog metadata. File bytes stay in Firestore.
export const documentCache = (hospitalId: string) =>
  createLocalStorageSyncStore<LibraryDocuments>(
    `hhr:library-documents:v1:${resolveLibraryVisibilityProjectId()}:${hospitalId}`,
    {
      fallback: EMPTY_DOCUMENTS,
      parse: raw => (raw ? decodeDocuments(JSON.parse(raw)) : EMPTY_DOCUMENTS),
      serialize: data => JSON.stringify(data),
    }
  );

const metadataPath = (hospitalId: string) =>
  getSettingsDocPath(SETTINGS_DOCS.CLINICAL_LIBRARY_DOCUMENTS, hospitalId);

// Firestore limits individual documents to 1 MiB. Only fetch bytes on demand.
const CHUNK_SIZE = 900 * 1024;
const chunkPath = (hospitalId: string, id: string, index: number) =>
  getSettingsDocPath(`clinicalLibraryFile_${id}_${index}`, hospitalId);

export type DocumentChange =
  | { operation: 'add'; file: File; title: string; group: UploadedDocument['group'] }
  | { operation: 'edit'; id: string; title: string; hidden: boolean }
  | { operation: 'delete'; id: string };

export const subscribeDocuments = (
  hospitalId: string,
  actor: ClinicalLibraryVisibilityActor,
  publish: (data: LibraryDocuments, confirmed: boolean) => void,
  fail: () => void
) => {
  if (!canReadClinicalLibraryVisibility(actor)) return;
  if (isSyntheticStoreEnabled()) {
    publish(EMPTY_DOCUMENTS, false);
    return;
  }
  const cache = documentCache(hospitalId);
  const session = guardAuthoringSession();
  let active = true;
  let unsubscribe: (() => void) | undefined;
  const current = () => active && session.isCurrent();
  const onError = () => {
    if (current()) fail();
  };
  void loadFirestoreStore()
    .then(({ db, doc, onSnapshot }) => {
      if (!current()) return;
      unsubscribe = onSnapshot(
        doc(db, metadataPath(hospitalId)),
        { includeMetadataChanges: true },
        snap => {
          if (!current() || snap.metadata.hasPendingWrites) return;
          try {
            if (snap.metadata.fromCache && !snap.exists()) return;
            const next = decodeDocuments(snap.data());
            if (snap.metadata.fromCache && next.revision < cache.getSnapshot().revision) return;
            if (!snap.metadata.fromCache) cache.set(next);
            publish(next, !snap.metadata.fromCache);
          } catch {
            onError();
          }
        },
        onError
      );
    })
    .catch(onError);
  return () => {
    active = false;
    unsubscribe?.();
  };
};

const readUpload = async (change: Extract<DocumentChange, { operation: 'add' }>) => {
  const { file, title, group } = change;
  if (!file.size || file.size > MAX_DOCUMENT_SIZE)
    throw new Error('El archivo debe pesar hasta 5 MB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const header = new TextDecoder().decode(bytes.subarray(0, 5));
  const format = file.name.toLowerCase().endsWith('.docx') ? 'docx' : 'pdf';
  if (format === 'pdf') {
    if (
      !file.name.toLowerCase().endsWith('.pdf') ||
      header !== '%PDF-' ||
      !new TextDecoder().decode(bytes.subarray(-1024)).includes('%%EOF')
    ) {
      throw new Error('Selecciona un PDF válido.');
    }
  } else {
    const { default: PizZip } = await import('pizzip');
    try {
      const archive = new PizZip(bytes);
      if (
        !archive.file('word/document.xml') ||
        !archive.file('[Content_Types].xml') ||
        archive.file('word/vbaProject.bin')
      )
        throw new Error();
    } catch {
      throw new Error('Selecciona un documento Word .docx sin macros.');
    }
  }
  const item: UploadedDocument = {
    id: 'upload-' + crypto.randomUUID().replaceAll('-', ''),
    title,
    group,
    format,
    size: bytes.length,
    hidden: false,
  };
  return { item, bytes };
};

export const saveDocument = async (
  hospitalId: string,
  actor: ClinicalLibraryVisibilityActor,
  revision: number,
  change: DocumentChange
): Promise<LibraryDocuments> => {
  if (
    !canReadClinicalLibraryVisibility(actor) ||
    !isAdminAppRole(actor.role) ||
    isSyntheticStoreEnabled()
  ) {
    throw new Error('La administración de documentos requiere una sesión de administrador.');
  }
  if (change.operation !== 'delete' && !validTitle(change.title))
    throw new Error('Escribe un título válido.');
  const session = guardAuthoringSession();
  session.check();
  const upload = change.operation === 'add' ? await readUpload(change) : null;
  const { db, doc, runTransaction, Bytes, serverTimestamp } = await loadFirestoreStore();
  session.check();
  const ref = doc(db, metadataPath(hospitalId));
  const saved = await runTransaction(db, async transaction => {
    session.check();
    const current = decodeDocuments((await transaction.get(ref)).data());
    session.check();
    if (current.revision !== revision) {
      throw new Error(
        'Otro administrador modificó el catálogo. Revisa la versión actual antes de continuar.'
      );
    }
    const items = [...current.items];
    if (upload) {
      items.push(upload.item);
      for (let offset = 0; offset < upload.bytes.length; offset += CHUNK_SIZE) {
        const chunk = upload.bytes.subarray(offset, offset + CHUNK_SIZE);
        transaction.set(doc(db, chunkPath(hospitalId, upload.item.id, offset / CHUNK_SIZE)), {
          bytes: Bytes.fromUint8Array(chunk),
        });
      }
    } else if (change.operation !== 'add') {
      const { id } = change;
      const index = items.findIndex(item => item.id === id);
      const previous = items[index];
      if (previous && 'group' in previous) {
        if (change.operation === 'delete') {
          items.splice(index, 1);
          for (let i = 0; i < Math.ceil(previous.size / CHUNK_SIZE); i++) {
            transaction.delete(doc(db, chunkPath(hospitalId, id, i)));
          }
        } else {
          items[index] = { ...previous, title: change.title, hidden: change.hidden };
        }
      } else {
        const original = CLINICAL_LIBRARY_ENTRIES.find(
          entry => entry.kind === 'document' && entry.id === id
        );
        if (!original || (previous && 'removed' in previous))
          throw new Error('El documento ya no está disponible.');
        if (index >= 0) items.splice(index, 1);
        if (change.operation === 'delete') items.push({ id, removed: true });
        else if (change.title !== original.title) items.push({ id, title: change.title });
      }
    }
    const next = decodeDocuments({ revision: revision + 1, items });
    transaction.set(ref, { ...next, updatedAt: serverTimestamp(), updatedByUid: actor.uid });
    return next;
  });
  session.check();
  documentCache(hospitalId).set(saved);
  return saved;
};

export const readUploadedDocument = async (
  hospitalId: string,
  actor: ClinicalLibraryVisibilityActor,
  item: UploadedDocument
): Promise<Blob> => {
  if (
    !canReadClinicalLibraryVisibility(actor) ||
    !isUploadedId(item.id) ||
    item.hidden ||
    isSyntheticStoreEnabled()
  ) {
    throw new Error('El documento no está disponible.');
  }
  const session = guardAuthoringSession();
  const { db, doc, getDocFromServer, Bytes } = await loadFirestoreStore();
  session.check();
  const chunks = await Promise.all(
    Array.from({ length: Math.ceil(item.size / CHUNK_SIZE) }, async (_, i) => {
      const data = await getDocFromServer(doc(db, chunkPath(hospitalId, item.id, i)));
      const bytes = data.data()?.bytes;
      if (!(bytes instanceof Bytes)) throw new Error('Archivo incompleto.');
      return bytes.toUint8Array();
    })
  );
  session.check();
  const blob = new Blob(chunks, {
    type:
      item.format === 'pdf'
        ? 'application/pdf'
        : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
  if (blob.size !== item.size) throw new Error('Archivo incompleto.');
  return blob;
};
