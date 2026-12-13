import type { FirebaseStorage } from 'firebase/storage';
import { DEFAULT_FILES_TIMEOUT_MS } from '@/services/backup/storageListSupport';
import { withStorageDeadline } from '@/services/backup/storageLookupContracts';
import { defaultStorageRuntime } from '@/services/firebase-runtime/storageRuntime';

/**
 * The signature and professional stamp images each person prints on their own requests.
 * Only their owner may read them (storage.rules), so they are read with the signed-in SDK as
 * blobs: a download URL would be a bearer link anyone holding it could open. Nothing is cached
 * in the browser: the computer is shared, and the next person must never see them.
 */
export type UserSignatureAssetKind = 'signature' | 'stamp';
export const USER_SIGNATURE_MAX_BYTES = 500 * 1024;
export const USER_SIGNATURE_CONTENT_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

export const buildUserSignatureStoragePath = (
  uid: string,
  kind: UserSignatureAssetKind = 'signature'
): string => `user-signatures/${uid}/${kind}`;

/** Why the file cannot be used as signature/stamp, in words for the user; null when valid. */
export const describeUserSignatureFileProblem = (
  file: Pick<File, 'type' | 'size'>,
  kind: UserSignatureAssetKind = 'signature'
): string | null => {
  const isStamp = kind === 'stamp';
  if (!(USER_SIGNATURE_CONTENT_TYPES as readonly string[]).includes(file.type)) {
    return isStamp
      ? 'El timbre debe ser una imagen PNG, JPG o WEBP.'
      : 'La firma debe ser una imagen PNG, JPG o WEBP.';
  }
  if (file.size > USER_SIGNATURE_MAX_BYTES) {
    return isStamp
      ? 'La imagen del timbre supera el límite de 500 KB.'
      : 'La imagen de la firma supera el límite de 500 KB.';
  }
  return null;
};

type SignatureStorageModule = Pick<
  typeof import('firebase/storage'),
  'deleteObject' | 'getBlob' | 'ref' | 'uploadBytes'
>;

export interface UserSignatureStorageRuntime {
  getStorage: () => Promise<FirebaseStorage>;
  loadStorageModule: () => Promise<SignatureStorageModule>;
}

const defaultSignatureStorageRuntime: UserSignatureStorageRuntime = {
  getStorage: defaultStorageRuntime.getStorage,
  loadStorageModule: () => import('firebase/storage'),
};

const isObjectNotFound = (error: unknown): boolean =>
  String((error as { code?: string })?.code || '').includes('object-not-found');

export const createUserSignatureService = (
  runtime: UserSignatureStorageRuntime = defaultSignatureStorageRuntime
) => {
  const assetRef = async (uid: string, kind: UserSignatureAssetKind = 'signature') => {
    if (!uid) throw new Error('No se pudo identificar al usuario actual.');
    const [storage, storageModule] = await Promise.all([
      runtime.getStorage(),
      runtime.loadStorageModule(),
    ]);
    return {
      storageModule,
      ref: storageModule.ref(storage, buildUserSignatureStoragePath(uid, kind)),
    };
  };

  return {
    /** The owner's signature or stamp, or null when they have none. A failed read throws. */
    async load(uid: string, kind: UserSignatureAssetKind = 'signature'): Promise<Blob | null> {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('Sin conexión para consultar la firma o el timbre.');
      }
      // Bound the whole read, including SDK startup. A late response cannot replace a retry.
      const read = assetRef(uid, kind).then(({ storageModule, ref }) => storageModule.getBlob(ref));
      try {
        return await withStorageDeadline(read, DEFAULT_FILES_TIMEOUT_MS, () => {
          throw new Error('Se agotó el tiempo de espera para consultar la firma o el timbre.');
        });
      } catch (error) {
        if (isObjectNotFound(error)) return null;
        throw error;
      }
    },

    async save(uid: string, file: File, kind: UserSignatureAssetKind = 'signature'): Promise<void> {
      const problem = describeUserSignatureFileProblem(file, kind);
      if (problem) throw new Error(problem);
      const { storageModule, ref } = await assetRef(uid, kind);
      await storageModule.uploadBytes(ref, file, {
        contentType: file.type,
        // Keeps the image out of the shared computer's HTTP cache.
        cacheControl: 'private, no-store',
      });
    },

    async remove(uid: string, kind: UserSignatureAssetKind = 'signature'): Promise<void> {
      const { storageModule, ref } = await assetRef(uid, kind);
      try {
        await storageModule.deleteObject(ref);
      } catch (error) {
        if (!isObjectNotFound(error)) throw error;
      }
    },
  };
};

export type UserSignatureService = ReturnType<typeof createUserSignatureService>;

export const userSignatureService = createUserSignatureService();
