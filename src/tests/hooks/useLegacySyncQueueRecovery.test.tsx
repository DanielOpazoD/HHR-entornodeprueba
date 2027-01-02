// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import * as cudyrOutbox from '@/services/storage/sync/cudyrArchiveOutbox';
import { useLegacySyncQueueRecovery } from '@/hooks/useLegacySyncQueueRecovery';
import type { SyncTask } from '@/services/storage/syncQueueTypes';

const OWNER_A = 'user:synthetic-legacy-a';
const OWNER_B = 'user:synthetic-legacy-b';

const admitOwner = (ownerKey: string, generation: string) => {
  localStorage.setItem(SESSION_OWNER_KEY, ownerKey);
  setSessionGeneration(generation, ownerKey, 'nurse_hospital');
};

describe('useLegacySyncQueueRecovery', () => {
  beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    await hospitalDB.syncQueue.clear();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await hospitalDB.syncQueue.clear();
  });

  it('refuses to download or dismiss cached legacy payloads after another tab replaces the session owner', async () => {
    admitOwner(OWNER_A, 'gen-a');
    await hospitalDB.syncQueue.add({
      opId: 'legacy-export-guard',
      type: 'UPDATE_DAILY_RECORD',
      key: 'daily:2026-11-10',
      ownerKey: OWNER_A,
      payload: { date: '2026-11-10' },
      timestamp: Date.now(),
      retryCount: 0,
      status: 'PENDING',
    } as unknown as SyncTask);

    const createObjectURL = vi.fn(() => 'blob:synthetic');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true });

    const { result } = renderHook(() => useLegacySyncQueueRecovery());
    await waitFor(() => expect(result.current.count).toBe(1));

    // Another tab replaces the browser owner in localStorage; getTabOwnerKey() now returns null.
    localStorage.setItem(SESSION_OWNER_KEY, OWNER_B);

    act(() => {
      result.current.downloadBackup();
    });
    expect(createObjectURL).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.dismiss();
    });
    expect(result.current.count).toBe(0);
    // Owner A's row stays intact in IndexedDB because the stale tab could not act for Owner A.
    expect(await hospitalDB.syncQueue.count()).toBe(1);
  });

  it('ignores a late async read that resolves after the session changed', async () => {
    admitOwner(OWNER_A, 'gen-a');
    let resolveRead!: (tasks: SyncTask[]) => void;
    vi.spyOn(cudyrOutbox, 'listOwnedLegacyDailyRecordTasks').mockImplementationOnce(
      () =>
        new Promise<SyncTask[]>(resolve => {
          resolveRead = resolve;
        })
    );

    const { result } = renderHook(() => useLegacySyncQueueRecovery());

    // Session switches before the pending read resolves.
    admitOwner(OWNER_B, 'gen-b');

    await act(async () => {
      resolveRead([
        {
          id: 1,
          opId: 'late-legacy-a',
          type: 'UPDATE_DAILY_RECORD',
          key: 'daily:2026-11-10',
          ownerKey: OWNER_A,
          payload: { date: '2026-11-10' },
          timestamp: Date.now(),
          retryCount: 0,
          status: 'PENDING',
        } as unknown as SyncTask,
      ]);
      await Promise.resolve();
    });

    expect(result.current.count).toBe(0);
  });
});
