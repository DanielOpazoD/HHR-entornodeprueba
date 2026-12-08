// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useStorageMigration } from '@/hooks/useStorageMigration';
import { storageMigrationLogger } from '@/hooks/hookLoggers';
import * as storageCore from '@/services/storage/indexeddb/indexedDbCore';
import * as storageMigration from '@/services/storage/indexeddb/indexedDbMigrationService';
import { restoreConsole, suppressConsole } from '@/tests/utils/consoleTestUtils';

vi.mock('@/services/storage/indexeddb/indexedDbCore', () => ({
  isIndexedDBAvailable: vi.fn(),
  isDatabaseInFallbackMode: vi.fn(),
  getLocalPersistenceRuntimeSnapshot: vi.fn(),
}));

vi.mock('@/services/storage/indexeddb/indexedDbMigrationService', () => ({
  migrateFromLocalStorage: vi.fn(),
}));

const createDeferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe('useStorageMigration', () => {
  let consoleSpies: Array<{ mockRestore: () => void }> = [];

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.removeItem('indexeddb_migration_complete');
    consoleSpies = suppressConsole(['warn', 'error']);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    restoreConsole(consoleSpies);
  });

  it('runs migration once without triggering extra root re-renders', async () => {
    vi.mocked(storageCore.isIndexedDBAvailable).mockReturnValue(true);
    vi.mocked(storageMigration.migrateFromLocalStorage).mockResolvedValue(true);
    let renderCount = 0;

    renderHook(() => {
      renderCount += 1;
      useStorageMigration();
    });

    await waitFor(() => {
      expect(storageMigration.migrateFromLocalStorage).toHaveBeenCalledTimes(1);
    });
    expect(renderCount).toBe(1);
  });

  it('stays idle when disabled', () => {
    vi.mocked(storageCore.isIndexedDBAvailable).mockReturnValue(true);

    renderHook(() => useStorageMigration({ enabled: false }));

    expect(storageCore.isIndexedDBAvailable).not.toHaveBeenCalled();
    expect(storageMigration.migrateFromLocalStorage).not.toHaveBeenCalled();
  });

  it('skips migration when IndexedDB is unavailable and logs a warning', async () => {
    vi.mocked(storageCore.isIndexedDBAvailable).mockReturnValue(false);
    const warnSpy = vi.spyOn(storageMigrationLogger, 'warn');

    renderHook(() => useStorageMigration());

    await waitFor(() => {
      expect(warnSpy).toHaveBeenCalledWith('IndexedDB not available, using localStorage only');
    });
    expect(storageMigration.migrateFromLocalStorage).not.toHaveBeenCalled();
  });

  it('logs migration errors without throwing', async () => {
    vi.mocked(storageCore.isIndexedDBAvailable).mockReturnValue(true);
    const failure = new Error('Migration failed');
    vi.mocked(storageMigration.migrateFromLocalStorage).mockRejectedValue(failure);
    const errorSpy = vi.spyOn(storageMigrationLogger, 'error');

    renderHook(() => useStorageMigration());

    await waitFor(() => {
      expect(errorSpy).toHaveBeenCalledWith('Storage migration failed', failure);
    });
  });

  it.each([true, false])(
    'deduplicates StrictMode replay with enabled initially %s',
    async initiallyEnabled => {
      vi.mocked(storageCore.isIndexedDBAvailable).mockReturnValue(true);
      const migration = createDeferred<boolean>();
      vi.mocked(storageMigration.migrateFromLocalStorage).mockReturnValue(migration.promise);
      const { rerender } = renderHook(({ enabled }) => useStorageMigration({ enabled }), {
        initialProps: { enabled: initiallyEnabled },
        reactStrictMode: true,
      });
      if (!initiallyEnabled) rerender({ enabled: true });
      await act(async () => {
        migration.resolve(true);
      });
      expect(storageMigration.migrateFromLocalStorage).toHaveBeenCalledTimes(1);
    }
  );

  it('reuses a pending migration across disabling and re-enabling', async () => {
    vi.mocked(storageCore.isIndexedDBAvailable).mockReturnValue(true);
    const migration = createDeferred<boolean>();
    vi.mocked(storageMigration.migrateFromLocalStorage).mockReturnValue(migration.promise);
    const { rerender } = renderHook(({ enabled }) => useStorageMigration({ enabled }), {
      initialProps: { enabled: true },
    });
    rerender({ enabled: false });
    rerender({ enabled: true });
    await act(async () => {
      migration.resolve(true);
    });
    expect(storageMigration.migrateFromLocalStorage).toHaveBeenCalledTimes(1);
  });

  it('ignores a disabled run failure and permits a fresh attempt after it settles', async () => {
    vi.mocked(storageCore.isIndexedDBAvailable).mockReturnValue(true);
    const migration = createDeferred<boolean>();
    const errorSpy = vi.spyOn(storageMigrationLogger, 'error');
    vi.mocked(storageMigration.migrateFromLocalStorage)
      .mockReturnValueOnce(migration.promise)
      .mockResolvedValueOnce(false);
    const { rerender } = renderHook(({ enabled }) => useStorageMigration({ enabled }), {
      initialProps: { enabled: true },
    });
    rerender({ enabled: false });
    await act(async () => {
      migration.reject(new Error('stale failure'));
    });
    expect(errorSpy).not.toHaveBeenCalled();
    await act(async () => {
      rerender({ enabled: true });
    });
    await waitFor(() => {
      expect(storageMigration.migrateFromLocalStorage).toHaveBeenCalledTimes(2);
    });
  });

  it('short-circuits synchronously when legacy storage migration already completed', () => {
    window.localStorage.setItem('indexeddb_migration_complete', 'true');

    renderHook(() => useStorageMigration({ enabled: true }));

    expect(storageCore.isIndexedDBAvailable).not.toHaveBeenCalled();
    expect(storageMigration.migrateFromLocalStorage).not.toHaveBeenCalled();
  });
});
