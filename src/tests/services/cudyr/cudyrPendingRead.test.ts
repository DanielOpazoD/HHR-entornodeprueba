// @vitest-environment node
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readPendingCudyrEpisodes } from '@/services/storage/sync/cudyrPendingRead';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import type { SyncTask } from '@/services/storage/syncQueueTypes';
import { asDexieDatabase } from '@/tests/helpers/dexieTestDatabase';
import { admitSyntheticSession, clearSyntheticSession } from '@/tests/utils/syntheticSession';

const row: SyncTask = {
  opId: 'a',
  timestamp: 1,
  retryCount: 0,
  ownerKey: 'owner',
  type: 'ARCHIVE_CUDYR',
  status: 'FAILED',
  payload: {
    request: {
      authorityDate: '2026-10-04',
      capture: { clinicalEpisodeId: 'episode' },
      evaluations: [{ recordedAt: '2026-10-03T03:00:00-05:00' }],
    },
  },
};
const expected = [{ clinicalEpisodeId: 'episode', dates: ['2026-10-04', '2026-10-02'] }];

beforeEach(async () => {
  admitSyntheticSession('owner', 'generation');
  await hospitalDB.syncQueue.clear();
});
afterEach(clearSyntheticSession);

it('reads only the matching CUDYR payload while keeping failed sends visible', async () => {
  await hospitalDB.syncQueue.bulkAdd([
    ...Array.from({ length: 497 }, (_, i) => ({
      ...row,
      opId: String(i),
      type: 'UPDATE_DAILY_RECORD' as const,
    })),
    { ...row, ownerKey: 'other' },
    { ...row, ownerKey: undefined },
    row,
  ]);
  const table = asDexieDatabase(hospitalDB).syncQueue;
  const read = vi.fn((task: SyncTask) => task);
  table.hook('reading', read);
  try {
    expect(await readPendingCudyrEpisodes()).toEqual(expected);
    expect(read).toHaveBeenCalledTimes(1);
    expect(await table.count()).toBe(500);
  } finally {
    table.hook('reading').unsubscribe(read);
  }
});

it('omits retired captures and leaves their tasks untouched', async () => {
  await hospitalDB.syncQueue.bulkAdd([row, { ...row, status: 'RETIRED' }]);
  expect(await readPendingCudyrEpisodes()).toEqual(expected);
  expect(await hospitalDB.syncQueue.count()).toBe(2);
});

it('rejects the result when the session changes during the read', async () => {
  await hospitalDB.syncQueue.add(row);
  const table = asDexieDatabase(hospitalDB).syncQueue;
  const changeOwner = (task: SyncTask) => {
    admitSyntheticSession('another', 'next');
    return task;
  };
  table.hook('reading', changeOwner);
  try {
    await expect(readPendingCudyrEpisodes()).rejects.toThrow('sesión cambió');
  } finally {
    table.hook('reading').unsubscribe(changeOwner);
  }
});
