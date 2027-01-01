// @vitest-environment jsdom
import {
  base,
  date,
  patch,
  setupHook,
  value,
  holdEditAcrossSessionChange,
  retainedForA,
  persistCalls,
  write,
  pauseWrite,
  abortQueueWrite,
} from './dailyRecordOffline.test-support';
import { applyPatches } from '@/utils/patchUtils';
import { captureAuthoringSession } from '@/services/session/authoringSession';
import { sessionClosedTaskState } from '@/services/storage/sync/syncQueueTaskFactory';
import { runExclusiveDailyRecordWrite } from '@/services/repositories/dailyRecordWriteCoordinator';
import { useDailyRecordSyncQuery } from '@/hooks/useDailyRecordSyncQuery';
import { UIContext } from '@/context/UIContext';
import { createTestUIValue } from '@/tests/support/uiTestContext';
import { renderHook, act, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { updatePartialDetailed as actualWrite } from '@/services/repositories/dailyRecordRepositoryWriteService';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { createDexieSyncQueueStore } from '@/services/storage/sync/dexieSyncQueueStore';
import { readOwnedSyncTasks } from '@/tests/helpers/readOwnedSyncTasks';
import {
  resolvePatchOutcomeFeedback,
  presentSyncOutcomeFeedback,
} from '@/hooks/controllers/dailyRecordSyncNotificationController';
import {
  clearSessionScopedClientState,
  reconcileAuthorizedSessionOwner,
} from '@/services/session/sessionScopedStorageService';

it('suppresses the previous author’s failure notice after a session change', async () => {
  await holdEditAcrossSessionChange('user:C1-B');
  write.release?.();
  const payload = (await write.inFlight) as { result: Awaited<ReturnType<typeof actualWrite>> };
  const error = vi.fn();
  presentSyncOutcomeFeedback(resolvePatchOutcomeFeedback(payload.result), 'Actualización', {
    error,
    warning: vi.fn(),
    success: vi.fn(),
  });
  expect(error).not.toHaveBeenCalled();
});

const withNotices = (
  BaseWrapper: ({ children }: { children: ReactNode }) => ReactNode,
  notices: ReturnType<typeof createTestUIValue>
) =>
  function NoticeWrapper({ children }: { children: ReactNode }) {
    return (
      <UIContext.Provider value={notices}>
        <BaseWrapper>{children}</BaseWrapper>
      </UIContext.Provider>
    );
  };

it('keeps late UI notifications from reaching the next session', async () => {
  const notices = createTestUIValue();
  pauseWrite();
  const setup = setupHook();
  const h = renderHook(() => useDailyRecordSyncQuery(date), {
    wrapper: withNotices(setup.wrapper, notices),
  });
  act(() => {
    write.inFlight = h.result.current.patchRecord(patch).catch((e: unknown) => e);
  });
  await waitFor(() => expect(persistCalls).toBe(1));
  // Logout as the app runs it: the census cache is cleared (useAuthState.ts, clearQueryCache).
  await clearSessionScopedClientState('manual', async () => setup.client.clear());
  await reconcileAuthorizedSessionOwner('user:C1-B');
  write.release?.();
  await write.inFlight;
  expect(notices.error).not.toHaveBeenCalled();
  expect(notices.warning).not.toHaveBeenCalled();
  expect(notices.success).not.toHaveBeenCalled();
  // Nothing of A's reaches B's cleared census: neither the edit nor a late rollback.
  expect(value(setup.client)).toBeUndefined();
});

it('direct repository patch retains its author while waiting for the lock', async () => {
  let unlock!: () => void;
  const gate = new Promise<void>(r => (unlock = r));
  const lock = runExclusiveDailyRecordWrite(date, () => gate);
  const write = actualWrite(date, patch, {
    authoringSession: captureAuthoringSession(),
    baseRecord: base,
  });
  await clearSessionScopedClientState('manual');
  await reconcileAuthorizedSessionOwner('user:C1-B');
  await hospitalDB.dailyRecords.put(base);
  unlock();
  await lock;
  await write;
  const tasks = await hospitalDB.syncQueue.toArray();
  expect(tasks[0].ownerKey).toBe('user:C1-A');
  expect(await hospitalDB.dailyRecords.get(date)).toEqual(base);
});
it.each(['user:C1-B', 'user:C1-A'])(
  'a full active queue for %s cannot discard the previous session edit',
  async nextOwner => {
    await holdEditAcrossSessionChange(nextOwner);
    await hospitalDB.syncQueue.bulkAdd(
      Array.from({ length: 192 }, (_, i) => ({
        opId: 'synthetic-B-' + i,
        ownerKey: nextOwner,
        type: 'UPDATE_DAILY_RECORD' as const,
        key: 'daily:' + new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10),
        payload: { ...base, date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10) },
        timestamp: i,
        retryCount: 0,
        status: 'PENDING' as const,
      }))
    );
    write.release?.();
    await write.inFlight;
    const owned = (await readOwnedSyncTasks('user:C1-A')).filter(task => task.status === 'FAILED');
    expect(owned).toMatchObject([retainedForA]);
    expect(await hospitalDB.syncQueue.count()).toBe(193);
  }
);

it('the same session still receives a failed persistence notice', async () => {
  const notices = createTestUIValue();
  const setup = setupHook();
  const h = renderHook(() => useDailyRecordSyncQuery(date), {
    wrapper: withNotices(setup.wrapper, notices),
  });
  abortQueueWrite();
  await act(async () => {
    await h.result.current.patchRecord(patch).catch(() => undefined);
  });
  expect(notices.error).toHaveBeenCalledWith('Cambio no guardado', expect.any(String));
  expect(value(setup.client)).toBe('BASE');
});

it('retention preserves every authored task field, including base, mutation identity and order', async () => {
  const h = setupHook();
  await act(async () => {
    await h.result.current.mutateAsync(patch);
  });
  const before = (await hospitalDB.syncQueue.toArray())[0];
  const author = captureAuthoringSession();
  const {
    id: _id,
    patchBaseValues: _values,
    patchBaseContext: _context,
    localProjectionBaseIds: _ids,
    ...raw
  } = before;
  await clearSessionScopedClientState('manual');
  await reconcileAuthorizedSessionOwner('user:C1-B');
  await hospitalDB.dailyRecords.put(base);
  const result = await createDexieSyncQueueStore().saveDailyRecordWithTask(
    before.payload as typeof base,
    raw,
    { baseRecord: base, patch, prepare: (record, changes) => applyPatches(record, changes) },
    undefined,
    author
  );
  const retained = (await hospitalDB.syncQueue.toArray()).find(task => task.id !== before.id)!;
  expect(result).toBe('retained_for_owner');
  expect(before.patchBaseValues).toEqual({ 'beds.R1.pathology': 'BASE' });
  expect(before.patchBaseContext).toBeDefined();
  expect(retained).toEqual({
    ...before,
    ...sessionClosedTaskState(),
    projectionReleased: true,
    id: retained.id,
  });
  expect(retained.id).toBeGreaterThan(before.id!);
  expect(await hospitalDB.dailyRecords.get(date)).toEqual(base);
});
