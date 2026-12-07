/**
 * All Firebase Storage objects in HHR hold confidential hospital or clinical data
 * (prescriptions, clinical attachments, wound-care photos/consents, census exports,
 * handoff backups, personal signatures). The service worker must never keep copies:
 * Cache Storage outlives the session on a shared workstation and answers offline
 * without re-evaluating Storage rules.
 */
const isFirebaseStorageOrigin = (url: URL): boolean =>
  url.origin.includes('firebasestorage.googleapis.com') ||
  url.origin.includes('firebasestorage.app');

/** Any Firebase Storage object URL must bypass Cache Storage completely. */
export const isPrivateStorageObjectUrl = (url: URL): boolean => isFirebaseStorageOrigin(url);

/**
 * Removes every cached Firebase Storage object and any legacy `firebase-*` runtime cache
 * held by this origin. Safe to call both on service worker activate and on logout.
 */
export const purgePrivateStorageObjectsFromCaches = async (
  cacheStorage: CacheStorage
): Promise<void> => {
  const cacheNames = await cacheStorage.keys();
  await Promise.all(
    cacheNames.map(async cacheName => {
      if (cacheName.startsWith('firebase-')) {
        await cacheStorage.delete(cacheName);
        return;
      }
      const cache = await cacheStorage.open(cacheName);
      const requests = await cache.keys();
      await Promise.all(
        requests
          .filter(request => {
            try {
              return isPrivateStorageObjectUrl(new URL(request.url));
            } catch {
              return false;
            }
          })
          .map(request => cache.delete(request))
      );
    })
  );
};
