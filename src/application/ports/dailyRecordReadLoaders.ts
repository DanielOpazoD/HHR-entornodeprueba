import { createCachedRuntimeLoader } from '@/services/runtime/createCachedRuntimeLoader';

export const loadDailyRecordReadService = createCachedRuntimeLoader(
  () => import('@/services/repositories/dailyRecordRepositoryReadService')
);

export const loadDailyRecordSyncService = createCachedRuntimeLoader(
  () => import('@/services/repositories/dailyRecordRepositorySyncService')
);

/** Load the read code and warm IndexedDB while credentials are checked. Each actual read still requires admission. */
export const preloadDailyRecordReadPath = () =>
  Promise.all([
    loadDailyRecordReadService(),
    // The subscription service already imports the remote loader and Firestore queries.
    loadDailyRecordSyncService(),
    import('@/services/storage/indexeddb/indexedDbCore')
      .then(module => module.ensureDbReady())
      .catch(() => undefined),
  ]);
