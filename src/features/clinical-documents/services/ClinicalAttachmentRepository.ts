import {
  deleteObject,
  getBlob,
  getDownloadURL,
  listAll,
  ref,
  uploadBytes,
  type FirebaseStorage,
} from 'firebase/storage';

import { getActiveHospitalId } from '@/constants/firestorePaths';
import type {
  ClinicalAttachmentAuditActor as ClinicalDocumentAuditActor,
  ClinicalAttachmentDocumentType as ClinicalDocumentType,
  ClinicalAttachmentFileKind,
  ClinicalAttachmentRecord,
} from '@/features/clinical-documents/contracts/clinicalAttachmentContracts';
import {
  buildClinicalAttachmentStoragePath,
  normalizeClinicalAttachmentRutKey,
  resolveClinicalAttachmentPatientLookupKeys,
} from '@/features/clinical-documents/controllers/clinicalAttachmentPathController';
import { doesClinicalDocumentMatchPatientIdentity } from '@/domain/clinical-episode/clinicalEpisode';
import { parseClinicalAttachmentRecord } from '@/features/clinical-documents/contracts/clinicalAttachmentRuntimeContracts';
import { resolveClinicalAttachmentFilePolicy } from '@/features/clinical-documents/controllers/clinicalAttachmentFilePolicy';
import {
  defaultFirebaseConfigRuntimeAdapter,
  type FirebaseConfigRuntimeAdapter,
} from '@/services/firebase-runtime/firebaseConfigRuntimeAdapter';
import {
  firestoreDb,
  type IDatabaseProvider,
} from '@/services/storage/firestore/firestoreDatabaseProvider';

export interface ClinicalAttachmentStorageRuntime {
  getStorage: () => Promise<FirebaseStorage>;
  ref: typeof ref;
  uploadBytes: typeof uploadBytes;
  getBlob: typeof getBlob;
  getDownloadURL: typeof getDownloadURL;
  deleteObject: typeof deleteObject;
  listAll: typeof listAll;
}

export const createClinicalAttachmentStorageRuntime = (
  adapter: FirebaseConfigRuntimeAdapter = defaultFirebaseConfigRuntimeAdapter
): ClinicalAttachmentStorageRuntime => ({
  getStorage: () => adapter.getStorage(),
  ref,
  uploadBytes,
  getBlob,
  getDownloadURL,
  deleteObject,
  listAll,
});

export const defaultClinicalAttachmentStorageRuntime = createClinicalAttachmentStorageRuntime();

const getClinicalAttachmentsCollectionPath = (hospitalId: string = getActiveHospitalId()): string =>
  `hospitals/${hospitalId}/clinicalAttachments`;

const sortClinicalAttachments = (records: ClinicalAttachmentRecord[]): ClinicalAttachmentRecord[] =>
  [...records].sort((left, right) => right.createdAt.localeCompare(left.createdAt));

interface ClinicalAttachmentListResult {
  records: ClinicalAttachmentRecord[];
  omittedCount: number;
}

const filterActiveClinicalAttachments = (records: unknown[]): ClinicalAttachmentListResult => {
  const activeRecords: ClinicalAttachmentRecord[] = [];
  let omittedCount = 0;
  for (const record of records) {
    try {
      const parsed = parseClinicalAttachmentRecord(record);
      if (parsed.status === 'active') activeRecords.push(parsed);
    } catch {
      omittedCount += 1;
    }
  }
  return { records: sortClinicalAttachments(activeRecords), omittedCount };
};

export interface UploadClinicalAttachmentInput {
  id: string;
  hospitalId?: string;
  patientRut: string;
  patientName?: string;
  episodeKey: string;
  admissionDate?: string;
  sourceDailyRecordDate?: string;
  bedId?: string;
  documentId?: string;
  documentType?: ClinicalDocumentType;
  sectionId?: string;
  file: File;
  displayName?: string;
  actor: ClinicalDocumentAuditActor;
  now: string;
  image?: ClinicalAttachmentRecord['image'];
}

export interface DeleteClinicalAttachmentInput {
  attachmentId: string;
  hospitalId?: string;
  storagePath: string;
  actor: ClinicalDocumentAuditActor;
  now: string;
}

export interface RenameClinicalAttachmentInput {
  attachmentId: string;
  hospitalId?: string;
  displayName: string;
  actor: ClinicalDocumentAuditActor;
  now: string;
}

export interface RegenerateClinicalAttachmentAccessInput {
  attachmentId: string;
  hospitalId?: string;
  storagePath: string;
  actor: ClinicalDocumentAuditActor;
  now: string;
}

interface ClinicalAttachmentRepositoryDependencies {
  db?: IDatabaseProvider;
  storageRuntime?: ClinicalAttachmentStorageRuntime;
}

export const createClinicalAttachmentRepository = ({
  db = firestoreDb,
  storageRuntime = defaultClinicalAttachmentStorageRuntime,
}: ClinicalAttachmentRepositoryDependencies = {}) => ({
  async upload(input: UploadClinicalAttachmentInput): Promise<ClinicalAttachmentRecord> {
    const hospitalId = input.hospitalId || getActiveHospitalId();
    const filePolicy = resolveClinicalAttachmentFilePolicy(input.file, { source: 'file-picker' });
    if (!filePolicy.fileKind || filePolicy.action === 'rejected') {
      throw new Error(filePolicy.message || 'Archivo del episodio no permitido.');
    }

    const storagePath = buildClinicalAttachmentStoragePath({
      hospitalId,
      patientRut: input.patientRut,
      episodeKey: input.episodeKey,
      attachmentId: input.id,
      fileName: input.file.name,
    });
    const storage = await storageRuntime.getStorage();
    const storageRef = storageRuntime.ref(storage, storagePath);

    await storageRuntime.uploadBytes(storageRef, input.file, {
      contentType: input.file.type,
      cacheControl: 'private, no-store',
      customMetadata: {
        module: 'clinical-attachments',
        hospitalId,
        patientRut: input.patientRut,
        episodeKey: input.episodeKey,
        attachmentId: input.id,
      },
    });

    // New clinical attachments never persist public bearer download URLs (Ley 20.584);
    // readers open them through authenticated Storage `getBlob(storagePath)`.
    const record = parseClinicalAttachmentRecord({
      id: input.id,
      hospitalId,
      patientRut: input.patientRut,
      patientRutKey: normalizeClinicalAttachmentRutKey(input.patientRut),
      patientName: input.patientName,
      episodeKey: input.episodeKey,
      admissionDate: input.admissionDate,
      sourceDailyRecordDate: input.sourceDailyRecordDate,
      bedId: input.bedId,
      documentId: input.documentId,
      documentType: input.documentType,
      sectionId: input.sectionId,
      storagePath,
      originalFileName: input.file.name,
      displayName: input.displayName || input.file.name,
      contentType: input.file.type,
      fileKind: filePolicy.fileKind as ClinicalAttachmentFileKind,
      sizeBytes: input.file.size,
      image: input.image,
      status: 'active',
      createdAt: input.now,
      createdBy: input.actor,
      updatedAt: input.now,
      updatedBy: input.actor,
    });

    try {
      await db.setDoc(getClinicalAttachmentsCollectionPath(hospitalId), input.id, record);
    } catch (error) {
      try {
        await storageRuntime.deleteObject(storageRef);
      } catch {
        // Best-effort cleanup; preserve the original metadata error for callers.
      }
      throw error;
    }

    return record;
  },

  async listByEpisode(
    episodeKey: string,
    hospitalId: string = getActiveHospitalId()
  ): Promise<ClinicalAttachmentListResult> {
    const records = await db.getDocs<unknown>(getClinicalAttachmentsCollectionPath(hospitalId), {
      where: [{ field: 'episodeKey', operator: '==', value: episodeKey }],
    });
    return filterActiveClinicalAttachments(records);
  },

  async listByPatient(
    patientRut: string,
    hospitalId: string = getActiveHospitalId()
  ): Promise<ClinicalAttachmentListResult> {
    const lookupKeys = resolveClinicalAttachmentPatientLookupKeys(patientRut);
    if (lookupKeys.length === 0) {
      return { records: [], omittedCount: 0 };
    }
    const whereConstraint =
      lookupKeys.length === 1
        ? { field: 'patientRutKey', operator: '==' as const, value: lookupKeys[0] }
        : { field: 'patientRutKey', operator: 'in' as const, value: lookupKeys };
    const records = await db.getDocs<unknown>(getClinicalAttachmentsCollectionPath(hospitalId), {
      where: [whereConstraint],
    });
    const parsed = filterActiveClinicalAttachments(records);
    if (lookupKeys.length === 1) {
      return parsed;
    }
    return {
      records: parsed.records.filter(record =>
        doesClinicalDocumentMatchPatientIdentity({ patientRut: record.patientRut }, patientRut)
      ),
      omittedCount: parsed.omittedCount,
    };
  },

  async rename(input: RenameClinicalAttachmentInput): Promise<void> {
    const hospitalId = input.hospitalId || getActiveHospitalId();
    await db.updateDoc(getClinicalAttachmentsCollectionPath(hospitalId), input.attachmentId, {
      displayName: input.displayName,
      updatedAt: input.now,
      updatedBy: input.actor,
    });
  },

  async loadBlob(storagePath: string): Promise<Blob> {
    const storage = await storageRuntime.getStorage();
    const storageRef = storageRuntime.ref(storage, storagePath);
    return storageRuntime.getBlob(storageRef);
  },

  async regenerateAccess(input: RegenerateClinicalAttachmentAccessInput): Promise<string> {
    const hospitalId = input.hospitalId || getActiveHospitalId();
    const storage = await storageRuntime.getStorage();
    const storageRef = storageRuntime.ref(storage, input.storagePath);
    const blob = await storageRuntime.getBlob(storageRef);
    const objectUrl = URL.createObjectURL(blob);

    // Clear any legacy persistent bearer downloadUrl instead of minting a new unexpiring token.
    await db.updateDoc(getClinicalAttachmentsCollectionPath(hospitalId), input.attachmentId, {
      downloadUrl: '',
      updatedAt: input.now,
      updatedBy: input.actor,
    });

    return objectUrl;
  },

  async delete(input: DeleteClinicalAttachmentInput): Promise<void> {
    const hospitalId = input.hospitalId || getActiveHospitalId();
    await db.updateDoc(getClinicalAttachmentsCollectionPath(hospitalId), input.attachmentId, {
      status: 'deleted',
      deletedAt: input.now,
      deletedBy: input.actor,
      updatedAt: input.now,
      updatedBy: input.actor,
    });

    try {
      const storage = await storageRuntime.getStorage();
      await storageRuntime.deleteObject(storageRuntime.ref(storage, input.storagePath));
    } catch {
      // Metadata already hides the attachment; physical cleanup can be retried later.
    }
  },
});

export const ClinicalAttachmentRepository = createClinicalAttachmentRepository();
