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

const MAX_PRESCRIPTION_IMAGE_OBJECT_URLS = 40;
const sessionObjectUrls = new Map<string, string>();
let subscribedToSessionChange = false;

const revokeObjectUrlSafe = (url: string): void => {
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url);
  }
};

export const revokeAllPrescriptionImageObjectUrls = (): void => {
  for (const url of sessionObjectUrls.values()) {
    revokeObjectUrlSafe(url);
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
      // Refresh LRU recency on hit.
      sessionObjectUrls.delete(storagePath);
      sessionObjectUrls.set(storagePath, cached);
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
      revokeObjectUrlSafe(objectUrl);
      throw new Error('La sesión cambió antes de cargar la receta.');
    }
    const previousUrl = sessionObjectUrls.get(storagePath);
    if (previousUrl && previousUrl !== objectUrl) {
      revokeObjectUrlSafe(previousUrl);
      sessionObjectUrls.delete(storagePath);
    }
    while (sessionObjectUrls.size >= MAX_PRESCRIPTION_IMAGE_OBJECT_URLS) {
      const oldestKey = sessionObjectUrls.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestUrl = sessionObjectUrls.get(oldestKey);
      sessionObjectUrls.delete(oldestKey);
      if (oldestUrl) revokeObjectUrlSafe(oldestUrl);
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
