// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useSystemHealthReporter } from '@/hooks/admin/useSystemHealthReporter';
import { buildAuthRuntimeSnapshot } from '@/services/auth/authRuntimeSnapshot';
import * as indexedDbErrorLogService from '@/services/storage/indexeddb/indexedDbErrorLogService';
import * as cudyrArchiveOutbox from '@/services/storage/sync/cudyrArchiveOutbox';
import { createAuthRenderHook, createTestAuthValue } from '@/tests/support/authTestContext';

const mocks = vi.hoisted(() => ({
  cudyrCounts: vi.fn(async () => ({ pending: 3, failed: 1 })),
  errorLogs: vi.fn(async () => [] as unknown[]),
  report: vi.fn(async () => true),
  auth: {
    currentUser: {
      uid: 'synthetic-health-user',
      email: 'health@example.test',
      displayName: 'Synthetic',
    },
    role: 'admin' as const,
    remoteSyncStatus: 'ready' as const,
    remoteSyncState: { mode: 'enabled', reason: 'ready' } as const,
    isLoading: false,
    isFirebaseConnected: true,
  },
}));

vi.unmock('@/context/AuthContext');
const renderHook = createAuthRenderHook(() =>
  createTestAuthValue({
    ...mocks.auth,
    sessionState: { status: 'authorized', user: mocks.auth.currentUser },
    authRuntime: buildAuthRuntimeSnapshot({
      sessionState: { status: 'authorized', user: mocks.auth.currentUser },
      authLoading: false,
      isFirebaseConnected: true,
      isOnline: true,
    }),
  })
);
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ isMutating: () => 0 }),
}));
vi.mock('@/services/admin/healthService', () => ({ reportUserHealth: mocks.report }));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.cudyrCounts.mockResolvedValue({ pending: 3, failed: 1 });
  vi.spyOn(cudyrArchiveOutbox, 'countPendingCudyrArchiveTasks').mockImplementation(
    mocks.cudyrCounts
  );
  vi.spyOn(indexedDbErrorLogService, 'getErrorLogs').mockImplementation(
    mocks.errorLogs as typeof indexedDbErrorLogService.getErrorLogs
  );
  vi.spyOn(indexedDbErrorLogService, 'saveErrorLog').mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

it('still reports health with zero queue counts when the CUDYR archive outbox read rejects', async () => {
  mocks.cudyrCounts.mockRejectedValueOnce(new Error('Synthetic outbox read failure'));
  renderHook(() => useSystemHealthReporter());

  await waitFor(() => expect(mocks.report).toHaveBeenCalledTimes(1));
  expect(mocks.report).toHaveBeenCalledWith(
    expect.objectContaining({
      isOnline: true,
      pendingSyncTasks: 0,
      failedSyncTasks: 0,
      retryingSyncTasks: 0,
    })
  );
});

it('still reports its CUDYR archive counts when the local error history cannot be read', async () => {
  mocks.errorLogs.mockRejectedValueOnce(new Error('Synthetic store failure'));
  renderHook(() => useSystemHealthReporter());

  await waitFor(() => expect(mocks.report).toHaveBeenCalledTimes(1));
  expect(mocks.report).toHaveBeenCalledWith(
    expect.objectContaining({
      pendingSyncTasks: 3,
      failedSyncTasks: 1,
      localErrorCount: 0,
    })
  );
});
