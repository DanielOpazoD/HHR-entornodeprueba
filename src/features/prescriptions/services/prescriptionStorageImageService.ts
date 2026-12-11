/**
 * Lazy resolver of session-scoped ObjectURLs for prescription images via
 * authenticated Firebase Storage `getBlob` (enforcing `storage.rules` without
 * minting permanent `getDownloadURL` bearer tokens). Cached per session and
 * revoked synchronously whenever the clinical session changes or closes.
 */

import { defaultStorageRuntime } from '@/services/firebase-runtime/storageRuntime';
import type { StorageRuntime } from '@/services/firebase-runtime/storageRuntime';
import { onSessionChange, sessionEpochGuard } from '@/services/session/sessionStorageTransition';

interface PrescriptionStorageImageServiceDeps {
  storageRuntime?: Pick<StorageRuntime, 'getStorage'>;
}

const sessionObjectUrls = new Map<string, string>();
let subscribedToSessionChange = false;

export const revokeAllPrescriptionImageObjectUrls = (): void => {
  for (const url of sessionObjectUrls.values()) {
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
    }
  }
  sessionObjectUrls.clear();
};

const ensureSessionCleanupSubscription = (): void => {
  if (subscribedToSessionChange) return;
  subscribedToSessionChange = true;
  onSessionChange(() => {
    revokeAllPrescriptionImageObjectUrls();
  });
};

const buildResolver =
  (storageRuntime: Pick<StorageRuntime, 'getStorage'> = defaultStorageRuntime) =>
  async (storagePath: string): Promise<string> => {
    if (!storagePath) {
      throw new Error('La ruta de Storage de la receta está vacía.');
    }
    ensureSessionCleanupSubscription();
    const cached = sessionObjectUrls.get(storagePath);
    if (cached) {
      return cached;
    }
    const isCurrent = sessionEpochGuard();
    const [{ ref, getBlob }, storage] = await Promise.all([
      import('firebase/storage'),
      storageRuntime.getStorage(),
    ]);
    const blob = await getBlob(ref(storage, storagePath));
    const objectUrl = URL.createObjectURL(blob);
    if (!isCurrent()) {
      URL.revokeObjectURL(objectUrl);
      throw new Error('La sesión cambió antes de cargar la receta.');
    }
    sessionObjectUrls.set(storagePath, objectUrl);
    return objectUrl;
  };

export const createPrescriptionStorageImageService = (
  deps: PrescriptionStorageImageServiceDeps = {}
) => ({
  resolveDownloadUrl: buildResolver(deps.storageRuntime),
});

export const resolvePrescriptionImageDownloadUrl =
  createPrescriptionStorageImageService().resolveDownloadUrl;
