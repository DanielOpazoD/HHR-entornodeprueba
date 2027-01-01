// @vitest-environment jsdom
import {
  base,
  date,
  patch,
  key,
  clients,
  local,
  setupHook,
  value,
  holdEditAcrossSessionChange,
  retainedForA,
  persistCalls,
  write,
  pauseWrite,
  abortQueueWrite,
} from './dailyRecordOffline.test-support';
import { captureAuthoringSession } from '@/services/session/authoringSession';
import {
  prepareRecordExport,
  waitForExportReadiness,
} from '@/hooks/controllers/exportReadinessController';
import { QueryClient, onlineManager } from '@tanstack/react-query';
import { renderHook, act, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useSaveDailyRecordMutation } from '@/hooks/useDailyRecordQuery';
import { processSyncQueue } from '@/services/storage/sync';
import { setDoc } from 'firebase/firestore';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { readOwnedSyncTasks } from '@/tests/helpers/readOwnedSyncTasks';
import { saveRecordStrict } from '@/services/storage/indexeddb/indexedDbRecordService';
import { resolveDailyRecordSyncStatus } from '@/hooks/controllers/dailyRecordSyncStatusController';
import {
  resolvePatchOutcomeFeedback,
  presentSyncOutcomeFeedback,
} from '@/hooks/controllers/dailyRecordSyncNotificationController';
import {
  getDailyRecordQueryKey,
  setAuthoritativeDailyRecordRead,
  setDailyRecordQueryData,
} from '@/hooks/controllers/dailyRecordQueryController';
import {
  clearSessionScopedClientState,
  reconcileAuthorizedSessionOwner,
} from '@/services/session/sessionScopedStorageService';
import * as pending from '@/hooks/controllers/dailyRecordPendingPatchController';
import * as operationalTelemetryRecorderModule from '@/services/observability/operationalTelemetryRecorder';

it('a: offline edit commits the row and authored task before reconnect', async () => {
  onlineManager.setOnline(false);
  const h = setupHook();
  act(() => h.result.current.mutate(patch));
  await waitFor(() => expect(h.result.current.isSuccess).toBe(true));
  expect(h.result.current.isPaused).toBe(false);
  expect(persistCalls).toBe(1);
  expect(await hospitalDB.syncQueue.toArray()).toMatchObject([
    {
      status: 'PENDING',
      ownerKey: 'user:C1-A',
      payload: { beds: { R1: { pathology: patch['beds.R1.pathology'] } } },
    },
  ]);
  expect((await hospitalDB.dailyRecords.get(date))?.beds.R1.pathology).toBe(
    patch['beds.R1.pathology']
  );
  onlineManager.setOnline(true);
  await h.client.resumePausedMutations();
  expect(persistCalls).toBe(1);
  expect(await hospitalDB.syncQueue.count()).toBe(1);
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
  // Let the existing short remote-ack lease expire, as the reconnect worker does.
  const task = (await hospitalDB.syncQueue.toArray())[0];
  vi.spyOn(Date, 'now').mockReturnValue((task.nextAttemptAt ?? Date.now()) + 1);
  await processSyncQueue();
  await processSyncQueue();
  expect(setDoc).toHaveBeenCalledTimes(1);
  expect(vi.mocked(setDoc).mock.calls[0][1]).toMatchObject({
    beds: { R1: { pathology: patch['beds.R1.pathology'] } },
  });
  expect(await hospitalDB.syncQueue.count()).toBe(0);
});
it('b: actual transaction abort rolls back row/task; hook drops patch and error feedback exists', async () => {
  abortQueueWrite();
  const h = setupHook();
  let payload: Awaited<ReturnType<typeof h.result.current.mutateAsync>>;
  await act(async () => {
    payload = await h.result.current.mutateAsync(patch);
  });
  expect(await hospitalDB.syncQueue.count()).toBe(0);
  expect((await hospitalDB.dailyRecords.get(date))?.beds.R1.pathology).toBe('BASE');
  expect(local.getItem(key)).toBeNull();
  expect(value(h.client)).toBe('BASE');
  const feedback = resolvePatchOutcomeFeedback(payload!.result);
  const error = vi.fn();
  presentSyncOutcomeFeedback(feedback, 'Actualización', {
    error,
    warning: vi.fn(),
    success: vi.fn(),
  });
  expect(error).toHaveBeenCalledWith('Cambio no guardado', expect.any(String));
  expect(resolveDailyRecordSyncStatus([h.result.current])).toBe('error');
  let time = 0;
  const prepared = await prepareRecordExport({
    expectedDate: date,
    readRecord: () =>
      h.client.getQueryData<{ record: typeof base }>(getDailyRecordQueryKey(date))!.record,
    warning: vi.fn(),
    flushBeforeExport: () =>
      waitForExportReadiness({
        expectedDate: date,
        readState: () => ({
          selectedDate: date,
          recordDate: date,
          syncStatus: resolveDailyRecordSyncStatus([h.result.current]),
          hasSaveException: h.result.current.isError,
        }),
        now: () => time,
        wait: async ms => {
          time += ms;
        },
      }),
  });
  expect(prepared?.record?.beds.R1.pathology).toBe('BASE');
  expect(prepared?.canPrint()).toBe(true);
});
it('d: six-minute mirror expiration keeps the durable edit', async () => {
  onlineManager.setOnline(false);
  const h = setupHook();
  act(() => h.result.current.mutate(patch));
  await waitFor(() => expect(local.getItem(key)).toContain('DIAGNOSTICO'));
  await waitFor(() => expect(h.result.current.isSuccess).toBe(true));
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now + 360000);
  expect(pending.applyPendingExplicitCensusPatch(date, base, base).beds.R1.pathology).toBe('BASE');
  expect(local.getItem(key)).toBeNull();
  expect(await hospitalDB.syncQueue.count()).toBe(1);
  onlineManager.setOnline(true);
  await waitFor(() => expect(h.result.current.isSuccess).toBe(true));
  expect((await hospitalDB.dailyRecords.get(date))?.beds.R1.pathology).toBe(
    patch['beds.R1.pathology']
  );
});
/** What the next person in the same tab sees once the server publishes the census day. */
const nextPersonSees = () => {
  const client = new QueryClient();
  clients.push(client);
  setDailyRecordQueryData(client, date, base);
  setAuthoritativeDailyRecordRead(client, date, base);
  return value(client);
};
it('e: logout keeps the durable edit with its owner; the next person never sees its overlay', async () => {
  const h = setupHook();
  await act(async () => {
    await h.result.current.mutateAsync(patch);
  });
  expect(await hospitalDB.syncQueue.count()).toBe(1);
  await clearSessionScopedClientState('manual');
  expect(local.getItem(key)).toBeNull();
  await reconcileAuthorizedSessionOwner('user:C1-B');
  const tasks = await hospitalDB.syncQueue.toArray();
  expect(tasks[0]).toMatchObject({
    ownerKey: 'user:C1-A',
    status: 'FAILED',
    projectionReleased: true,
    payload: { beds: { R1: { pathology: patch['beds.R1.pathology'] } } },
  });
  expect(await hospitalDB.dailyRecords.count()).toBe(0);
  expect(await readOwnedSyncTasks('user:C1-B')).toEqual([]);
  expect(nextPersonSees()).toBe('BASE');
  expect(pending.applyPendingExplicitCensusPatch(date, base, base).beds.R1.pathology).toBe('BASE');
  expect(local.getItem(key)).toBeNull();
});
it('e: the same person signing in again keeps the unsent task, not the previous overlay', async () => {
  onlineManager.setOnline(false);
  const h = setupHook();
  act(() => h.result.current.mutate(patch));
  await waitFor(() => expect(h.result.current.isSuccess).toBe(true));
  await clearSessionScopedClientState('manual');
  await reconcileAuthorizedSessionOwner('user:C1-A');
  expect(await hospitalDB.syncQueue.toArray()).toMatchObject([
    {
      ownerKey: 'user:C1-A',
      payload: { beds: { R1: { pathology: patch['beds.R1.pathology'] } } },
    },
  ]);
  expect(nextPersonSees()).toBe('BASE');
});
it('e: an edit still on its way to the outbox at logout stays with its author, off the next person’s day', async () => {
  const telemetrySpy = vi
    .spyOn(operationalTelemetryRecorderModule, 'recordOperationalTelemetry')
    .mockImplementation(() => {});
  try {
    await holdEditAcrossSessionChange('user:C1-B');
    expect(nextPersonSees()).toBe('BASE');
    // B's census reads the day before A's held write lands.
    await hospitalDB.dailyRecords.put(base);
    write.release?.();
    await write.inFlight;
    const tasks = await hospitalDB.syncQueue.toArray();
    expect(await readOwnedSyncTasks('user:C1-B')).toEqual([]);
    expect(tasks).toMatchObject([retainedForA]);
    expect((await hospitalDB.dailyRecords.get(date))?.beds.R1.pathology).toBe('BASE');
    expect(setDoc).not.toHaveBeenCalled();
    expect(telemetrySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'sync_queue_write_retained_for_owner',
        context: expect.objectContaining({ date, ownerKey: 'user:C1-A' }),
      })
    );
    expect(nextPersonSees()).toBe('BASE');
  } finally {
    telemetrySpy.mockRestore();
  }
});
it('e: an edit in flight while its author signs out and back in waits for review like their other work', async () => {
  await holdEditAcrossSessionChange('user:C1-A');
  write.release?.();
  await write.inFlight;
  expect(await hospitalDB.syncQueue.toArray()).toMatchObject([retainedForA]);
  expect(await hospitalDB.dailyRecords.get(date)).toBeUndefined();
});
it('e: an edit still waiting for its turn when its author signs out stays theirs too', async () => {
  pauseWrite();
  const h = setupHook();
  const second = { 'beds.R1.pathology': 'DIAGNOSTICO SINTETICO C1 BIS' };
  let waiting: Promise<unknown> | undefined;
  act(() => {
    write.inFlight = h.result.current.mutateAsync(patch).catch(error => error);
  });
  await waitFor(() => expect(persistCalls).toBe(1));
  act(() => {
    waiting = h.result.current.mutateAsync(second).catch(error => error);
  });
  // The second edit has begun; it waits behind the first for the date's turn.
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  await clearSessionScopedClientState('manual');
  await reconcileAuthorizedSessionOwner('user:C1-B');
  await hospitalDB.dailyRecords.put(base);
  write.release?.();
  await write.inFlight;
  await waiting;
  expect(await readOwnedSyncTasks('user:C1-B')).toEqual([]);
  const tasks = await hospitalDB.syncQueue.toArray();
  expect(tasks.map(({ ownerKey, status }) => ({ ownerKey, status }))).toEqual([
    { ownerKey: 'user:C1-A', status: 'FAILED' },
    { ownerKey: 'user:C1-A', status: 'FAILED' },
  ]);
  expect((await hospitalDB.dailyRecords.get(date))?.beds.R1.pathology).toBe('BASE');
});
it('e-control: an edit held without a session change still writes the day and its pending task', async () => {
  pauseWrite();
  const h = setupHook();
  act(() => {
    write.inFlight = h.result.current.mutateAsync(patch).catch(error => error);
  });
  await waitFor(() => expect(persistCalls).toBe(1));
  write.release?.();
  await write.inFlight;
  expect(await hospitalDB.syncQueue.toArray()).toMatchObject([
    { ownerKey: 'user:C1-A', status: 'PENDING' },
  ]);
  expect((await hospitalDB.dailyRecords.get(date))?.beds.R1.pathology).toBe(
    patch['beds.R1.pathology']
  );
});
it('f: independent module reads the mirror; Dexie admission preserves the durable edit', async () => {
  onlineManager.setOnline(false);
  const h = setupHook();
  act(() => h.result.current.mutate(patch));
  await waitFor(() => expect(local.getItem(key)).toContain('DIAGNOSTICO'));
  await waitFor(() => expect(h.result.current.isSuccess).toBe(true));
  vi.resetModules();
  const tabB = await import('@/hooks/controllers/dailyRecordPendingPatchController');
  expect(tabB.applyPendingExplicitCensusPatch(date, base, base).beds.R1.pathology).toBe(
    patch['beds.R1.pathology']
  );
  expect(await hospitalDB.syncQueue.count()).toBe(1);
  onlineManager.setOnline(true);
  await waitFor(() => expect(h.result.current.isSuccess).toBe(true));
  const admission = await saveRecordStrict(base, { preserveUnresolvedWrites: true });
  expect(admission.ok).toBe(true);
  expect(admission.retainedRecord?.beds.R1.pathology).toBe(patch['beds.R1.pathology']);
});

it('g-control: complete repository path commits offline without a remote acknowledgement', async () => {
  onlineManager.setOnline(false);
  const h = setupHook();
  act(() => h.result.current.mutate(patch));
  await waitFor(() => expect(local.getItem(key)).toContain('DIAGNOSTICO'));
  await waitFor(() => expect(h.result.current.isSuccess).toBe(true));
  expect(h.result.current.isPaused).toBe(false);
  expect(await hospitalDB.syncQueue.count()).toBe(1);
  onlineManager.setOnline(true);
  await waitFor(() => expect(h.result.current.isSuccess).toBe(true));
  expect(await hospitalDB.syncQueue.count()).toBe(1);
  expect((await hospitalDB.dailyRecords.get(date))?.beds.R1.pathology).toBe(
    patch['beds.R1.pathology']
  );
  expect(resolveDailyRecordSyncStatus([h.result.current])).toBe('local');
});

it('full save reaches the existing durable outbox offline', async () => {
  onlineManager.setOnline(false);
  const h = setupHook();
  const save = renderHook(() => useSaveDailyRecordMutation(), { wrapper: h.wrapper });
  const record = { ...base, nursesDayShift: ['SYNTHETIC NURSE'] };
  act(() =>
    save.result.current.mutate({
      authoringSession: captureAuthoringSession(),
      record,
      baseRecord: base,
    })
  );
  await waitFor(() => expect(save.result.current.isSuccess).toBe(true));
  expect((await hospitalDB.dailyRecords.get(date))?.nursesDayShift).toEqual(['SYNTHETIC NURSE']);
  expect(await hospitalDB.syncQueue.toArray()).toMatchObject([
    { status: 'PENDING', ownerKey: 'user:C1-A' },
  ]);
});
it.each([
  { partial: patch, options: { requireRemoteAuthorityFirst: true } },
  {
    partial: { 'beds.R1.medicalHandoffEntries': [] },
    options: { requireRemoteAuthorityFirst: true },
  },
])('remote-authority patch remains paused without a local task: %j', async input => {
  onlineManager.setOnline(false);
  const h = setupHook();
  act(() => h.result.current.mutate(input));
  await waitFor(() => expect(h.result.current.isPaused).toBe(true));
  expect(persistCalls).toBe(0);
  expect(await hospitalDB.syncQueue.count()).toBe(0);
  expect((await hospitalDB.dailyRecords.get(date))?.beds.R1.pathology).toBe('BASE');
  expect(local.getItem(key)).toBeNull();
  onlineManager.setOnline(true);
  await h.client.resumePausedMutations();
});
it('remote-first full save stays paused offline', async () => {
  onlineManager.setOnline(false);
  const h = setupHook();
  const save = renderHook(() => useSaveDailyRecordMutation(), { wrapper: h.wrapper });
  act(() =>
    save.result.current.mutate({
      authoringSession: captureAuthoringSession(),
      record: base,
      rayenStructuralWriteGuard: true,
    })
  );
  await waitFor(() => expect(save.result.current.isPaused).toBe(true));
  expect(await hospitalDB.syncQueue.count()).toBe(0);
  onlineManager.setOnline(true);
  await h.client.resumePausedMutations();
});
it('c: reload with fresh modules recovers the durable row and task', async () => {
  onlineManager.setOnline(false);
  const h = setupHook();
  act(() => h.result.current.mutate(patch));
  await waitFor(() => expect(local.getItem(key)).toContain('DIAGNOSTICO'));
  await waitFor(() => expect(h.result.current.isSuccess).toBe(true));
  h.unmount();
  const freshModule = await vi.importActual<typeof pending>(
    '@/hooks/controllers/dailyRecordPendingPatchController'
  );
  const stored = (await hospitalDB.dailyRecords.get(date))!;
  expect(
    freshModule.applyPendingExplicitCensusPatch(date, stored, undefined).beds.R1.pathology
  ).toBe(patch['beds.R1.pathology']);
  expect(freshModule.applyPendingExplicitCensusPatch(date, stored, stored).beds.R1.pathology).toBe(
    patch['beds.R1.pathology']
  );
  expect(await hospitalDB.syncQueue.count()).toBe(1);
  // Discard module memory really, retaining jsdom storage and fake IndexedDB, as a reload.
  vi.resetModules();
  const reloaded = await import('@/hooks/controllers/dailyRecordPendingPatchController');
  const { hospitalDB: reopened } = await import('@/services/storage/indexeddb/indexedDbCore');
  expect((await reopened.dailyRecords.get(date))?.beds.R1.pathology).toBe(
    patch['beds.R1.pathology']
  );
  expect(await reopened.syncQueue.toArray()).toMatchObject([
    { status: 'PENDING', ownerKey: 'user:C1-A' },
  ]);
  reopened.close();
  expect(reloaded.applyPendingExplicitCensusPatch(date, stored, stored).beds.R1.pathology).toBe(
    patch['beds.R1.pathology']
  );
  onlineManager.setOnline(true);
  await h.client.resumePausedMutations();
});
