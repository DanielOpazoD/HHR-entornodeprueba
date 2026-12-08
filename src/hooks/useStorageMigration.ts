/**
 * Runs the legacy one-time localStorage → IndexedDB migration once an authenticated session starts.
 * Side-effect-only hook: avoids unnecessary root state updates and re-renders during app bootstrap.
 */

import { useEffect, useRef } from 'react';
import { storageMigrationLogger } from '@/hooks/hookLoggers';

interface UseStorageMigrationOptions {
  enabled?: boolean;
}

const LEGACY_MIGRATION_COMPLETE_KEY = 'indexeddb_migration_complete';

const isLegacyStorageMigrationAlreadyComplete = (): boolean => {
  try {
    return (
      typeof window !== 'undefined' &&
      window.localStorage?.getItem(LEGACY_MIGRATION_COMPLETE_KEY) === 'true'
    );
  } catch {
    return false;
  }
};

const runStorageMigrationOnce = async (): Promise<boolean> => {
  // Lazy-load Dexie/IndexedDB migration modules only once an authenticated session enables migration.
  const { isIndexedDBAvailable } = await import('@/services/storage/indexeddb/indexedDbCore');
  if (!isIndexedDBAvailable()) {
    storageMigrationLogger.warn('IndexedDB not available, using localStorage only');
    return false;
  }

  const { migrateFromLocalStorage } =
    await import('@/services/storage/indexeddb/indexedDbMigrationService');
  return migrateFromLocalStorage();
};

export const useStorageMigration = (options: UseStorageMigrationOptions = {}): void => {
  const { enabled = true } = options;
  const pendingMigrationRef = useRef<Promise<boolean> | null>(null);

  useEffect(() => {
    if (!enabled || isLegacyStorageMigrationAlreadyComplete()) {
      return;
    }

    let cancelled = false;
    // Assign synchronously so StrictMode replays and disable/re-enable share one in-flight run.
    const migration = pendingMigrationRef.current ?? runStorageMigrationOnce();
    pendingMigrationRef.current = migration;

    void migration
      .catch(error => {
        if (!cancelled) {
          storageMigrationLogger.error('Storage migration failed', error);
        }
      })
      .finally(() => {
        if (pendingMigrationRef.current === migration) {
          pendingMigrationRef.current = null;
        }
      });

    return () => {
      cancelled = true;
    };
  }, [enabled]);
};
