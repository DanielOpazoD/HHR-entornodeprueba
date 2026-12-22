// @vitest-environment jsdom
import { captureAuthoringSession } from '@/services/session/authoringSession';
import 'fake-indexeddb/auto';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useRayenSyncAudit } from '@/features/rayen-import/hooks/useRayenSyncAudit';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { updatePartialDetailed } from '@/services/repositories/dailyRecordRepositoryWriteService';
import { ConcurrencyError } from '@/services/storage/syncErrorCatalog';
import type { DailyRecord } from '@/types/domain/dailyRecord';

import { SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import { readDailyRecordQueueState } from '@/services/storage/sync/dailyRecordSyncQueueReadService';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { getLocalForDateWithMeta } from '@/services/repositories/dailyRecordRepositoryReadService';
import { createRayenCensusDiffApplication } from '@/features/rayen-import/workflow/rayenCensusDiffApplication';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import { QueryClient } from '@tanstack/react-query';
import { server } from '../services/repositories/dailyRecordWriteResultParityServer.test-support';
vi.mock('@/services/repositories/repositoryConfig', async () =>
  (
    await import('../services/repositories/dailyRecordWriteResultParityServer.test-support')
  ).scriptedRepositoryConfig()
);
vi.mock('@/services/storage/firestore/firestoreRecordWrites', async importOriginal =>
  (
    await import('../services/repositories/dailyRecordWriteResultParityServer.test-support')
  ).scriptedFirestoreRecordWrites(importOriginal)
);
vi.mock('@/services/storage/firestore/firestoreRecordQueries', async importOriginal =>
  (
    await import('../services/repositories/dailyRecordWriteResultParityServer.test-support')
  ).scriptedFirestoreRecordQueries(importOriginal)
);
beforeEach(async () => {
  await hospitalDB.syncQueue.clear();
  await hospitalDB.dailyRecords.clear();
  server.enabled = false;
  server.writes = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem(SESSION_OWNER_KEY);
});

it('retries the audit against the fresh base without enqueuing stale metadata offline', async () => {
  const date = '2026-10-24';
  const oldBase: DailyRecord = {
    date,
    beds: {},
    discharges: [],
    transfers: [],
    cma: [],
    nurses: [],
    activeExtraBeds: [],
    lastUpdated: `${date}T10:00:00.000Z`,
    rayenSyncHistory: [],
  };
  await hospitalDB.dailyRecords.put({
    ...oldBase,
    rayenSyncHistory: [
      {
        id: 'other-run',
        startedAt: `${date}T10:01:00.000Z`,
        by: 'OTRO OPERADOR SINTETICO',
        status: 'complete',
      },
    ],
  });
  const loadDailyRecord = vi.fn(async () => {
    const fresh = await hospitalDB.dailyRecords.get(date);
    if (!fresh) throw new Error('Synthetic record missing');
    return fresh;
  });
  const patchDailyRecord = vi
    .fn<Parameters<typeof useRayenSyncAudit>[0]['patchDailyRecord']>()
    .mockRejectedValueOnce(new ConcurrencyError('Conflicto sintetico de otra corrida'))
    .mockImplementation(({ partial, options }) =>
      updatePartialDetailed(date, partial, {
        ...options,
        authoringSession: captureAuthoringSession(),
      })
    );
  const { result } = renderHook(() =>
    useRayenSyncAudit({
      currentRecordRef: { current: oldBase },
      patchDailyRecord,
      loadDailyRecord,
      actor: 'OPERADOR SINTETICO',
      createId: () => 'retried-run',
      now: () => new Date(`${date}T11:00:00.000Z`),
    })
  );
  act(() => result.current.startRun());
  await act(async () => result.current.failRun('snapshot_error'));

  expect(loadDailyRecord).toHaveBeenCalledWith(date);
  expect(patchDailyRecord).toHaveBeenCalledTimes(2);
  const stored = await hospitalDB.dailyRecords.get(date);
  expect(stored?.rayenSyncHistory?.map(e => e.id)).toEqual(['other-run']);
  expect(patchDailyRecord.mock.calls[1][0].options).toMatchObject({
    requireAtomicCas: true,
    requireRemoteAuthorityFirst: true,
    requireConfirmedRecord: true,
  });
  expect(await hospitalDB.syncQueue.count()).toBe(0);
});

it('recovers a legacy history conflict on the next sync, preserving concurrent events and ignoring local clinical content', async () => {
  const ownerKey = 'user:synthetic';
  localStorage.setItem(SESSION_OWNER_KEY, ownerKey);
  const date = '2026-11-17';
  const prior = {
    id: 'server',
    status: 'complete' as const,
    startedAt: date + 'T08:00:00Z',
    by: 'A',
  };
  const day: DailyRecord = {
    date,
    beds: {},
    discharges: [],
    transfers: [],
    cma: [],
    nurses: ['SERVER'],
    activeExtraBeds: [],
    lastUpdated: date + 'T09:00:00.000Z',
    rayenSync: { runId: prior.id, by: prior.by, at: prior.startedAt, status: 'complete' },
    rayenSyncHistory: [prior],
  };
  server.enabled = true;
  server.remoteDay = day;
  server.answer = { kind: 'accepts_with_receipt' };
  const local = {
    ...day,
    nurses: ['STALE'],
    lastUpdated: date + 'T10:00:00.000Z',
    rayenSyncHistory: [
      { ...prior, id: 'local', status: 'failed' as const },
      { ...prior, status: 'applied' as const },
    ],
  };
  await hospitalDB.dailyRecords.put(local);
  const id = await hospitalDB.syncQueue.add({
    type: 'UPDATE_DAILY_RECORD',
    key: 'daily:' + date,
    ownerKey,
    opId: 'audit',
    status: 'CONFLICT',
    timestamp: Date.now(),
    retryCount: 0,
    payload: local,
    lastErrorCode: 'daily_record_field_changed_elsewhere',
    syncContract: { changedPaths: ['rayenSyncHistory', 'rayenSync'] },
  });
  const read = () => readDailyRecordQueueState(date, local.lastUpdated);
  expect((await read()).pendingRayenHistory).toEqual(local.rayenSyncHistory);
  localStorage.setItem(SESSION_OWNER_KEY, 'user:other');
  expect((await read()).pendingRayenHistory).toBeUndefined();
  localStorage.setItem(SESSION_OWNER_KEY, ownerKey);
  await hospitalDB.syncQueue.update(id, {
    syncContract: { changedPaths: ['rayenSyncHistory', 'nurses'] },
  });
  expect((await read()).pendingRayenHistory).toBeUndefined();
  await hospitalDB.syncQueue.update(id, {
    syncContract: { changedPaths: ['rayenSyncHistory', 'rayenSync'] },
  });
  const run = { ...prior, id: 'next', sourceDate: date, startedAt: date + 'T11:00:00Z' };
  const diff = {
    admissions: [],
    updates: [],
    moves: [],
    discharges: [],
    pendingAdministrativeDischarges: [],
    conflicts: [],
    unchangedCount: 0,
    summary: {
      admissions: 0,
      updates: 0,
      moves: 0,
      discharges: 0,
      pendingAdministrativeDischarges: 0,
      conflicts: 0,
      unchanged: 0,
    },
  } as CensusImportDiff;
  const saveDailyRecord = vi.fn();
  const { result } = renderHook(() =>
    createRayenCensusDiffApplication({
      ensureRun: () => run,
      applyRunToRecord: base => ({
        record: {
          ...base,
          rayenSync: { at: run.startedAt, by: run.by, runId: run.id, status: 'applied' },
          rayenSyncHistory: [{ ...run, status: 'applied' }, ...(base.rayenSyncHistory ?? [])],
        },
      }),
      saveDailyRecord,
      checkpointRepository: {
        updatePartial: (date, patch, options) =>
          updatePartialDetailed(date, patch, {
            ...options,
            authoringSession: captureAuthoringSession(),
          }),
      },
      queryClient: new QueryClient(),
      loadAuthoritativeRecord: vi.fn(async () => {
        throw new Error('unexpected re-read');
      }),
      loadLocalRecord: getLocalForDateWithMeta,
      recordRunPerformance: vi.fn(),
    })
  );
  await result.current(day, diff, undefined, guardAuthoringSession());
  expect(server.writes).toBe(2);
  expect(saveDailyRecord).not.toHaveBeenCalled();
  expect(await hospitalDB.syncQueue.count()).toBe(0);
  const confirmed = await hospitalDB.dailyRecords.get(date);
  expect(confirmed?.nurses).toEqual(['SERVER']);
  expect(confirmed?.rayenSync?.runId).toBe('next');
  expect(confirmed?.rayenSyncHistory).toEqual(
    expect.arrayContaining([
      prior,
      expect.objectContaining({ id: 'local' }),
      expect.objectContaining({ id: 'next' }),
    ])
  );
});
