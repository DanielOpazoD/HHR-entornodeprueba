// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import {
  ensureDbReady,
  getLocalPersistenceRuntimeSnapshot,
  HangaRoaDatabase,
  hospitalDB,
} from '@/services/storage/indexeddb/indexedDbCore';
import {
  INDEXED_DB_RECOVERY_RETRY_DELAYS_MS,
  MAX_BACKGROUND_RECOVERY_ATTEMPTS,
} from '@/services/storage/indexeddb/indexedDbRecovery';
import type { SyncTask } from '@/services/storage/syncQueueTypes';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  hospitalDB.close();
});

it('bounds automatic open attempts and recovers durable ARCHIVE_CUDYR work when storage returns', async () => {
  const pending: SyncTask = {
    type: 'ARCHIVE_CUDYR',
    key: 'cudyr:cap-synthetic-1',
    ownerKey: 'user:synthetic',
    status: 'PENDING',
    opId: 'ARCHIVE_CUDYR:cudyr:cap-synthetic-1:1',
    timestamp: 1,
    retryCount: 0,
    payload: {
      id: 'cap-synthetic-1',
      request: {
        schemaVersion: 1,
        authorityDate: '2026-05-12',
        runId: 'run-synthetic-1',
        evaluations: [],
      },
    },
  };
  const initial = new HangaRoaDatabase();
  await initial.open();
  const id = await initial.syncQueue.add(pending);
  initial.close();

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const open = vi
    .spyOn(HangaRoaDatabase.prototype, 'open')
    .mockRejectedValue(new DOMException('Internal error opening backing store', 'UnknownError'));
  const started = ensureDbReady();
  await vi.advanceTimersByTimeAsync(200_000);
  await started;
  expect(getLocalPersistenceRuntimeSnapshot().runtimeState).toBe('recoverable');
  expect(open).toHaveBeenCalledTimes(
    (1 + MAX_BACKGROUND_RECOVERY_ATTEMPTS) * INDEXED_DB_RECOVERY_RETRY_DELAYS_MS.length
  );
  expect(vi.getTimerCount()).toBe(0);

  open.mockRestore();
  vi.useRealTimers();
  await ensureDbReady({ allowRecoveryWhenMock: true });
  expect(getLocalPersistenceRuntimeSnapshot().runtimeState).toBe('ok');
  expect(await hospitalDB.syncQueue.get(id)).toEqual({ ...pending, id });
});
