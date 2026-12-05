// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  ensureDbReady: vi.fn(),
  isDatabaseInFallbackMode: vi.fn(),
  uniqueKeys: vi.fn(),
  deleteRecord: vi.fn(),
  syncQueueToArray: vi.fn(),
  deleteIndexedDatabase: vi.fn(),
  resolveFirestoreLocalCacheMode: vi.fn(),
}));

vi.mock('@/services/storage/indexeddb/indexedDbCore', () => ({
  ensureDbReady: mocks.ensureDbReady,
  isDatabaseInFallbackMode: mocks.isDatabaseInFallbackMode,
  hospitalDB: {
    dailyRecords: {
      where: () => ({
        between: () => ({
          uniqueKeys: mocks.uniqueKeys,
        }),
      }),
      delete: mocks.deleteRecord,
    },
    syncQueue: {
      toArray: mocks.syncQueueToArray,
    },
  },
}));

vi.mock('@/services/storage/indexeddb/indexedDbDeleteController', () => ({
  deleteIndexedDatabase: mocks.deleteIndexedDatabase,
}));

vi.mock('@/services/firebase-runtime/firebaseEnvironmentPolicy', () => ({
  resolveFirestoreLocalCacheMode: mocks.resolveFirestoreLocalCacheMode,
}));

import {
  LEGACY_FIRESTORE_CACHE_CLEANED_KEY,
  LOCAL_DAILY_RECORD_PRUNE_LAST_RUN_KEY,
  cleanupLegacyFirestorePersistentCache,
  pruneOldSyncedLocalDailyRecords,
} from '@/services/storage/indexeddb/indexedDbLocalHygieneService';

describe('indexedDbLocalHygieneService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    mocks.ensureDbReady.mockResolvedValue(undefined);
    mocks.isDatabaseInFallbackMode.mockReturnValue(false);
    mocks.uniqueKeys.mockResolvedValue([]);
    mocks.deleteRecord.mockResolvedValue(undefined);
    mocks.syncQueueToArray.mockResolvedValue([]);
    mocks.deleteIndexedDatabase.mockResolvedValue(undefined);
    mocks.resolveFirestoreLocalCacheMode.mockReturnValue('memory');
  });

  afterEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('prunes old synced dailyRecords while preserving syncQueue, pending patches, and activeDate', async () => {
    mocks.uniqueKeys.mockResolvedValue([
      '2025-01-10', // prunable
      '2025-02-15', // protected by syncQueue task.key
      '2025-03-01', // protected by syncQueue payload.date
      '2025-03-10', // protected by localStorage pending patch
      '2025-04-01', // protected as activeDate
    ]);
    mocks.syncQueueToArray.mockResolvedValue([
      { id: 1, key: 'dailyRecord:2025-02-15', payload: {} },
      { id: 2, key: 'other', payload: { date: '2025-03-01' } },
    ]);
    window.localStorage.setItem(
      'hhr_pending_daily_record_patches_v1',
      JSON.stringify({ '2025-03-10': { 'beds.R1.pathology': 'Pendiente' } })
    );

    const prunedCount = await pruneOldSyncedLocalDailyRecords({
      activeDate: '2025-04-01',
      todayIso: '2026-12-03',
      nowMs: 1_700_000_000_000,
    });

    expect(prunedCount).toBe(1);
    expect(mocks.deleteRecord).toHaveBeenCalledTimes(1);
    expect(mocks.deleteRecord).toHaveBeenCalledWith('2025-01-10');
    expect(window.localStorage.getItem(LOCAL_DAILY_RECORD_PRUNE_LAST_RUN_KEY)).toBe(
      '1700000000000'
    );

    // Throttled within 24h unless forced.
    mocks.deleteRecord.mockClear();
    const skippedCount = await pruneOldSyncedLocalDailyRecords({
      activeDate: '2025-04-01',
      todayIso: '2026-12-03',
      nowMs: 1_700_000_000_000 + 60_000,
    });
    expect(skippedCount).toBe(0);
    expect(mocks.deleteRecord).not.toHaveBeenCalled();
  });

  it('cleans legacy Firestore localStorage keys and firestore/* databases once in memory mode', async () => {
    window.localStorage.setItem('firestore_sequence_number_hhr-pruebas', '163975');
    window.localStorage.setItem('firestore_targets_1_hhr-pruebas', '{}');
    window.localStorage.setItem('hhr_firebase_config', '{"projectId":"hhr-pruebas"}');
    window.localStorage.setItem('firebase:authUser:key:[DEFAULT]', '{"uid":"u1"}');

    const databasesMock = vi.fn().mockResolvedValue([
      { name: 'HangaRoaDB', version: 10 },
      { name: 'firebaseLocalStorageDb', version: 1 },
      { name: 'firestore/[DEFAULT]/hhr-pruebas/main', version: 18 },
    ]);
    Object.defineProperty(window, 'indexedDB', {
      configurable: true,
      value: { databases: databasesMock },
    });

    const first = await cleanupLegacyFirestorePersistentCache();
    expect(first).toEqual({ removedStorageKeys: 2, removedDatabases: 1 });
    expect(window.localStorage.getItem('firestore_sequence_number_hhr-pruebas')).toBeNull();
    expect(window.localStorage.getItem('firestore_targets_1_hhr-pruebas')).toBeNull();
    expect(window.localStorage.getItem('hhr_firebase_config')).toBe('{"projectId":"hhr-pruebas"}');
    expect(window.localStorage.getItem('firebase:authUser:key:[DEFAULT]')).toBe('{"uid":"u1"}');
    expect(mocks.deleteIndexedDatabase).toHaveBeenCalledTimes(1);
    expect(mocks.deleteIndexedDatabase).toHaveBeenCalledWith(
      'firestore/[DEFAULT]/hhr-pruebas/main'
    );
    expect(window.localStorage.getItem(LEGACY_FIRESTORE_CACHE_CLEANED_KEY)).toBe('1');

    // Second invocation is a one-shot no-op.
    mocks.deleteIndexedDatabase.mockClear();
    const second = await cleanupLegacyFirestorePersistentCache();
    expect(second).toEqual({ removedStorageKeys: 0, removedDatabases: 0 });
    expect(mocks.deleteIndexedDatabase).not.toHaveBeenCalled();
  });

  it('skips legacy Firestore cleanup when persistent cache mode is explicitly enabled', async () => {
    mocks.resolveFirestoreLocalCacheMode.mockReturnValue('persistent-multi-tab');
    window.localStorage.setItem('firestore_targets_1_hhr-pruebas', '{}');

    const result = await cleanupLegacyFirestorePersistentCache();

    expect(result).toEqual({ removedStorageKeys: 0, removedDatabases: 0 });
    expect(window.localStorage.getItem('firestore_targets_1_hhr-pruebas')).toBe('{}');
    expect(mocks.deleteIndexedDatabase).not.toHaveBeenCalled();
  });
});
