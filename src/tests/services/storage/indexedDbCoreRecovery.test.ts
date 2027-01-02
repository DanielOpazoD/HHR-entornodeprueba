import { describe, expect, it, vi } from 'vitest';
import {
  recoverIndexedDbInitialOpenRuntimeFailure,
  restoreIndexedDbFromMockFallback,
} from '@/services/storage/indexeddb/indexedDbRecovery';
import type { IndexedDbDatabaseLike } from '@/services/storage/indexeddb/indexedDbContracts';

const createDatabase = (name: string): IndexedDbDatabaseLike =>
  ({
    name,
  }) as unknown as IndexedDbDatabaseLike;

describe('indexedDbCoreRecovery', () => {
  it('recreates the real database after mock fallback', () => {
    const currentDatabase = createDatabase('mock-shell');
    const realDatabase = createDatabase('real');
    const attachDatabaseEvents = vi.fn();

    const outcome = restoreIndexedDbFromMockFallback({
      currentDatabase,
      createDatabase: () => realDatabase,
      attachDatabaseEvents,
      recordRecoveryFailure: vi.fn(),
    });

    expect(outcome).toEqual({
      database: realDatabase,
      fallbackMode: false,
    });
    expect(attachDatabaseEvents).toHaveBeenCalledWith(realDatabase);
  });

  it('keeps the active database in mock fallback when recreation fails', () => {
    const currentDatabase = createDatabase('mock-shell');
    const constructionError = new Error('indexeddb unavailable');
    const recordRecoveryFailure = vi.fn();

    const outcome = restoreIndexedDbFromMockFallback({
      currentDatabase,
      createDatabase: () => {
        throw constructionError;
      },
      attachDatabaseEvents: vi.fn(),
      recordRecoveryFailure,
    });

    expect(outcome).toEqual({
      database: currentDatabase,
      fallbackMode: true,
    });
    expect(recordRecoveryFailure).toHaveBeenCalledWith(constructionError);
  });

  it('wraps initial open recovery around the in-memory fallback of the runtime database', async () => {
    const currentDatabase = createDatabase('current');
    const activateMockFallback = vi.fn(() => currentDatabase);

    const outcome = await recoverIndexedDbInitialOpenRuntimeFailure({
      error: { name: 'VersionError', message: 'newer schema' },
      database: currentDatabase,
      activateMockFallback,
    });

    expect(activateMockFallback).toHaveBeenCalledTimes(1);
    expect(outcome.database).toBe(currentDatabase);
    expect(outcome.fallbackMode).toBe(true);
  });

  it('replaces tables and transaction with the in-memory implementation on default runtime fallback', async () => {
    const brokenTransaction = vi.fn(() => {
      throw new Error('Dexie database failed to open');
    });
    const brokenDatabase = {
      isOpen: () => false,
      open: vi.fn(),
      close: vi.fn(),
      delete: vi.fn(),
      on: vi.fn(),
      transaction: brokenTransaction,
    } as unknown as IndexedDbDatabaseLike;

    const outcome = await recoverIndexedDbInitialOpenRuntimeFailure({
      error: { name: 'UnknownError', message: 'backing store blocked' },
      database: brokenDatabase,
    });

    expect(outcome.fallbackMode).toBe(true);
    expect(outcome.database.isOpen()).toBe(true);
    expect(outcome.database.dailyRecords.db).toBeUndefined();
    await outcome.database.transaction('rw', outcome.database.settings, async () => {
      await outcome.database.settings.bulkPut([{ id: 'k1', value: 'v1' }]);
    });
    expect(await outcome.database.settings.get('k1')).toEqual({ id: 'k1', value: 'v1' });
    expect(brokenTransaction).not.toHaveBeenCalled();
  });
});
