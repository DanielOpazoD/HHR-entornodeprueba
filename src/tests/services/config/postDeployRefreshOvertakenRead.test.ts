import * as operationalTelemetryRecorderModule from '@/services/observability/operationalTelemetryRecorder';
/* Synthetic only: the post-deploy refresh through the real sync path and the real local stores. */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const recordOperationalTelemetry = vi.hoisted(() => vi.fn());
const loadRemoteRecordWithFallback = vi.hoisted(() => vi.fn());
let telemetryRecorderSpy: ReturnType<typeof vi.spyOn> | undefined;
beforeEach(() => {
  telemetryRecorderSpy = vi
    .spyOn(operationalTelemetryRecorderModule, 'recordOperationalTelemetry')
    .mockImplementation(
      recordOperationalTelemetry as typeof operationalTelemetryRecorderModule.recordOperationalTelemetry
    );
});
afterEach(() => {
  telemetryRecorderSpy?.mockRestore();
});

vi.mock('@/services/repositories/dailyRecordRemoteLoader', () => ({
  loadRemoteRecordWithFallback,
}));

import { QueryClient } from '@tanstack/react-query';
import { executePostDeployRecentRecordRefresh } from '@/services/config/postDeployRecentRecordRefresh';
import { getForDateWithMeta } from '@/services/repositories/dailyRecordRepositoryReadService';
import { fetchRemoteDailyRecordQuery } from '@/hooks/controllers/dailyRecordQueryController';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { SyncTask } from '@/services/storage/syncQueueTypes';
import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';

// Remote sync on for this file through the real runtime switch, not a module double.
setFirestoreEnabled(true);

const today = '2026-10-29';
const yesterday = '2026-10-28';
const marker = {
  version: 1 as const,
  reason: 'version-change' as const,
  fromVersion: 'synthetic-old',
  toVersion: 'synthetic-new',
  createdAt: '2026-10-29T03:00:00.000Z',
};
const serverDay = (date: string, lastUpdated: string) => ({
  ...DataFactory.createMockDailyRecord(date, { beds: {} }),
  lastUpdated,
});
const run = (clearMarker = vi.fn()) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return executePostDeployRecentRecordRefresh({
    todayDateString: today,
    readMarker: () => marker,
    clearMarker,
    readRemoteRecord: date =>
      fetchRemoteDailyRecordQuery(queryClient, { getForDateWithMeta }, date),
  }).then(result => ({ result, clearMarker }));
};

const addPending = (day: ReturnType<typeof serverDay>, overrides: Partial<SyncTask> = {}) =>
  hospitalDB.syncQueue.add({
    opId: 'synthetic-held',
    ownerKey: 'user:synthetic-other',
    type: 'UPDATE_DAILY_RECORD',
    key: `daily:${day.date}`,
    payload: day,
    timestamp: 1,
    retryCount: 0,
    status: 'PENDING',
    ...overrides,
  });

beforeEach(async () => {
  localStorage.setItem(SESSION_OWNER_KEY, 'user:synthetic-current');
  await hospitalDB.dailyRecords.clear();
  await hospitalDB.syncQueue.clear();
  recordOperationalTelemetry.mockReset();
  loadRemoteRecordWithFallback.mockReset();
});
afterEach(() => localStorage.clear());

it('keeps the marker and reports a retry, not a failure, when another reader overtakes the read', async () => {
  loadRemoteRecordWithFallback.mockImplementation(async (date: string) => {
    // What the open census can do on its own while this read is on its way.
    if (date === today) {
      await hospitalDB.dailyRecords.put(serverDay(today, '2026-10-29T12:00:05.000Z'));
    }
    return { record: serverDay(date, '2026-10-29T12:00:00.000Z'), serverConfirmed: true };
  });

  const { result, clearMarker } = await run();

  // An overtaken read does not prove where the copy that stayed came from.
  expect(result.status).toBe('failed');
  expect(clearMarker).not.toHaveBeenCalled();
  expect(recordOperationalTelemetry.mock.calls[0]?.[0]).toMatchObject({
    operation: 'post_deploy_recent_record_refresh',
    status: 'degraded',
    issues: ['failed'],
  });
});

it('keeps the marker and reports a retry, not a failure, when the server cannot be read', async () => {
  const local = serverDay(today, '2026-10-29T11:00:00.000Z');
  await hospitalDB.dailyRecords.put(local);
  loadRemoteRecordWithFallback.mockRejectedValue(new Error('synthetic offline'));

  const { result, clearMarker } = await run();

  expect(result.status).toBe('failed');
  expect((await getForDateWithMeta(today, false)).record?.lastUpdated).toBe(local.lastUpdated);
  expect(clearMarker).not.toHaveBeenCalled();
  expect(recordOperationalTelemetry).toHaveBeenCalledOnce();
  expect(recordOperationalTelemetry.mock.calls[0]?.[0]).toMatchObject({
    operation: 'post_deploy_recent_record_refresh',
    status: 'degraded',
    issues: ['failed'],
  });
});

it('keeps the local copy when the server confirms absence and refreshes the other day', async () => {
  const local = serverDay(today, '2026-10-29T11:00:00.000Z');
  const remote = serverDay(yesterday, '2026-10-28T12:00:00.000Z');
  await hospitalDB.dailyRecords.put(local);
  loadRemoteRecordWithFallback.mockImplementation(async (date: string) => ({
    record: date === today ? null : remote,
    serverConfirmed: true,
  }));

  const { result, clearMarker } = await run();
  expect(result.status).toBe('completed');
  expect(clearMarker).toHaveBeenCalledOnce();
  expect(await hospitalDB.dailyRecords.get(today)).toEqual(local);
  expect((await hospitalDB.dailyRecords.get(yesterday))?.lastUpdated).toBe(remote.lastUpdated);
});

it.each(['before', 'during'] as const)(
  "keeps another user's pending day and send added %s the read",
  async timing => {
    const local = serverDay(today, '2026-10-29T11:00:00.000Z');
    const remote = serverDay(today, '2026-10-29T12:00:00.000Z');
    await hospitalDB.dailyRecords.put(local);
    if (timing === 'before') await addPending(local);
    loadRemoteRecordWithFallback.mockImplementation(async () => {
      if (timing === 'during') await addPending(local);
      return { record: remote, serverConfirmed: true };
    });

    const { result, clearMarker } = await run();
    expect(result.status).toBe('failed');
    expect(clearMarker).not.toHaveBeenCalled();
    expect(await hospitalDB.dailyRecords.get(today)).toEqual(local);
    expect(await hospitalDB.syncQueue.toArray()).toMatchObject([
      {
        key: `daily:${today}`,
        ownerKey: 'user:synthetic-other',
        status: 'PENDING',
        payload: local,
      },
    ]);
  }
);

it('updates the local copy when the only send left has released its projection', async () => {
  const local = serverDay(today, '2026-10-29T11:00:00.000Z');
  const remote = serverDay(today, '2026-10-29T12:00:00.000Z');
  await hospitalDB.dailyRecords.put(local);
  const id = await addPending(local, { status: 'FAILED', projectionReleased: true });
  const before = await hospitalDB.syncQueue.get(id);
  loadRemoteRecordWithFallback.mockImplementation(async (date: string) => ({
    record: date === today ? remote : null,
    serverConfirmed: true,
  }));

  const { result, clearMarker } = await run();
  expect(result.status).toBe('completed');
  expect(clearMarker).toHaveBeenCalledOnce();
  expect((await hospitalDB.dailyRecords.get(today))?.lastUpdated).toBe(remote.lastUpdated);
  expect(await hospitalDB.syncQueue.get(id)).toEqual(before);
});
