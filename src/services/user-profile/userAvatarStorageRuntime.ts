import type { FirebaseStorage } from 'firebase/storage';
import { defaultFirebaseConfigRuntimeAdapter } from '@/services/firebase-runtime/firebaseConfigRuntimeAdapter';
import { createCachedRuntimeLoader } from '@/services/runtime/createCachedRuntimeLoader';

type FirebaseStorageModule = Pick<
  typeof import('firebase/storage'),
  'deleteObject' | 'getDownloadURL' | 'ref' | 'uploadBytes'
>;

export interface UserAvatarStorageRuntime {
  getStorage: () => Promise<FirebaseStorage>;
  loadStorageModule: () => Promise<FirebaseStorageModule>;
}

// Reading the avatar in the navbar must not pull in the document editor.
export const defaultUserAvatarStorageRuntime: UserAvatarStorageRuntime = {
  getStorage: defaultFirebaseConfigRuntimeAdapter.getStorage,
  loadStorageModule: createCachedRuntimeLoader(async () => {
    const { deleteObject, getDownloadURL, ref, uploadBytes } = await import('firebase/storage');
    return { deleteObject, getDownloadURL, ref, uploadBytes };
  }),
};
