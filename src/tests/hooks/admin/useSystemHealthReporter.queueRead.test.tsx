// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useSystemHealthReporter } from '@/hooks/admin/useSystemHealthReporter';
import { buildAuthRuntimeSnapshot } from '@/services/auth/authRuntimeSnapshot';
import * as indexedDbErrorLogService from '@/services/storage/indexeddb/indexedDbErrorLogService';
import { createAuthRenderHook, createTestAuthValue } from '@/tests/support/authTestContext';

const mocks = vi.hoisted(() => ({
  operations: vi.fn(),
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
vi.mock('@/services/storage/sync', () => ({
  listRecentSyncQueueOperations: mocks.operations,
  getSyncQueueTelemetry: async () => ({
    pending: 3,
    failed: 1,
    conflict: 0,
    retrying: 1,
    oldestPendingAgeMs: 5000,
    batchSize: 25,
    readState: 'ok',
    runtimeState: 'degraded',
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  vi.spyOn(indexedDbErrorLogService, 'getErrorLogs').mockImplementation(
    mocks.errorLogs as typeof indexedDbErrorLogService.getErrorLogs
  );
  vi.spyOn(indexedDbErrorLogService, 'saveErrorLog').mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

it('still reports known queue counts when the recent-operation read rejects', async () => {
  mocks.operations.mockRejectedValue(new Error('Synthetic recent-operation failure'));
  renderHook(() => useSystemHealthReporter());

  await waitFor(() => expect(mocks.report).toHaveBeenCalledTimes(1));
  expect(mocks.report).toHaveBeenCalledWith(
    expect.objectContaining({
      isOnline: true,
      pendingSyncTasks: 3,
      failedSyncTasks: 1,
      retryingSyncTasks: 1,
    })
  );
});

it('still reports its other counts when the local error history cannot be read', async () => {
  mocks.operations.mockResolvedValue([]);
  mocks.errorLogs.mockRejectedValueOnce(new Error('Synthetic store failure'));
  renderHook(() => useSystemHealthReporter());

  await waitFor(() => expect(mocks.report).toHaveBeenCalledTimes(1));
  expect(mocks.report).toHaveBeenCalledWith(expect.objectContaining({ pendingSyncTasks: 3 }));
});
