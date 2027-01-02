import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readPendingCudyrEpisodes } from '@/features/cudyr/services/cudyrPendingRead';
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
const expected = [
  {
    clinicalEpisodeId: 'episode',
    dates: ['2026-10-04', '2026-10-03', '2026-10-02'],
    contextUnknownBefore: '2026-10-04',
  },
];

beforeEach(async () => {
  admitSyntheticSession('owner', 'generation');
  await hospitalDB.syncQueue.clear();
});
afterEach(clearSyntheticSession);

it('reads only the matching CUDYR payload while keeping failed sends visible', async () => {
  await hospitalDB.syncQueue.bulkAdd([
    ...Array.from({ length: 496 }, (_, i) => ({
      ...row,
      opId: String(i),
      ownerKey: `other-${i}`,
    })),
    {
      ...row,
      opId: 'legacy-daily-residue',
      type: 'UPDATE_DAILY_RECORD',
    } as unknown as SyncTask,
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

it('includes preceding clinical day across month boundaries for queued captures, annulments, and evening evaluations (R3-08)', async () => {
  await hospitalDB.syncQueue.bulkAdd([
    {
      opId: 'oct1-annulment',
      timestamp: 1,
      retryCount: 0,
      ownerKey: 'owner',
      type: 'ARCHIVE_CUDYR',
      status: 'PENDING',
      payload: {
        request: {
          authorityDate: '2026-10-01',
          evaluations: [
            {
              clinicalEpisodeId: 'ep-annul',
              recordedAt: '2026-10-01T21:00:00-05:00',
              isDeleted: true,
            },
          ],
        },
      },
    },
    {
      opId: 'oct1-capture',
      timestamp: 2,
      retryCount: 0,
      ownerKey: 'owner',
      type: 'ARCHIVE_CUDYR',
      status: 'PENDING',
      payload: {
        request: {
          authorityDate: '2026-10-01',
          capture: { clinicalEpisodeId: 'ep-cap' },
          evaluations: [],
        },
      },
    },
    {
      opId: 'oct1-evening-positive',
      timestamp: 3,
      retryCount: 0,
      ownerKey: 'owner',
      type: 'ARCHIVE_CUDYR',
      status: 'PENDING',
      payload: {
        request: {
          authorityDate: '2026-10-01',
          evaluations: [
            {
              clinicalEpisodeId: 'ep-eve',
              recordedAt: '2026-10-01T20:15:00-05:00',
              isDeleted: false,
            },
          ],
        },
      },
    },
  ]);

  const items = await readPendingCudyrEpisodes();
  expect(items).toHaveLength(3);
  for (const item of items) {
    expect(item.dates).toContain('2026-10-01');
    expect(item.dates).toContain('2026-09-30');
  }
});

it('includes earlier nights covered by capture.sourcePlacements across month boundaries (R4-05)', async () => {
  await hospitalDB.syncQueue.add({
    opId: 'sep2-historical-placement',
    timestamp: 4,
    retryCount: 0,
    ownerKey: 'owner',
    type: 'ARCHIVE_CUDYR',
    status: 'PENDING',
    payload: {
      request: {
        authorityDate: '2026-09-02',
        capture: {
          clinicalEpisodeId: 'ep-cma-aug30',
          sourcePlacements: [
            {
              clinicalEpisodeId: 'ep-cma-aug30',
              sourceMappingId: 'map-1',
              sourceBedId: 'CMA1',
              sourceBedLabel: 'CMA 1',
              sourceDepartmentId: 'dep-cma',
              sourceDepartmentLabel: 'CMA',
              sourceVersion: 'v1',
              sourceStartAt: '2026-08-30T15:00:00-06:00',
              sourceEndAt: '2026-08-31T08:00:00-06:00',
              currentAssignment: false,
              isDeleted: false,
              bedId: 'CMA1',
              modality: 'cma',
            },
          ],
        },
        evaluations: [],
      },
    },
  });

  const items = await readPendingCudyrEpisodes();
  expect(items).toHaveLength(1);
  expect(items[0]?.dates).toContain('2026-08-30');
  expect(items[0]?.dates).toContain('2026-08-31');
  expect(items[0]?.dates).toContain('2026-09-02');
});

it('expands captured retroactive movement range without flagging unknown context (R13-02)', async () => {
  await hospitalDB.syncQueue.add({
    opId: 'sep2-retro-discharge-context',
    timestamp: 5,
    retryCount: 0,
    ownerKey: 'owner',
    type: 'ARCHIVE_CUDYR',
    status: 'PENDING',
    payload: {
      id: '00000000-0000-4000-8000-000000130201',
      contextCaptured: true,
      contextAffectedRange: { from: '2026-08-30', to: '2026-09-02' },
      request: {
        authorityDate: '2026-09-02',
        capture: { clinicalEpisodeId: 'ep-retro-aug31' },
        evaluations: [],
      },
    },
  });

  const items = await readPendingCudyrEpisodes();
  expect(items).toHaveLength(1);
  expect(items[0]?.contextUnknownBefore).toBeUndefined();
  expect(items[0]?.dates).toContain('2026-08-30');
  expect(items[0]?.dates).toContain('2026-08-31');
  expect(items[0]?.dates).toContain('2026-09-02');
});
