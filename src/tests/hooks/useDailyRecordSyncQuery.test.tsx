// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useDailyRecordSyncQuery } from '@/hooks/useDailyRecordSyncQuery';
import { RepositoryProvider, createRepositoryContainer } from '@/context/RepositoryContext';
import { buildMockDailyRecordRepository } from '@/tests/factories/dailyRecordRepositoryMock';
import { createQueryClientTestWrapper } from '@/tests/utils/queryClientTestUtils';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecordWriteResult } from '@/services/repositories/contracts/dailyRecordResults';

const confirmedWrite: DailyRecordWriteResult = {
  date: '2025-12-27',
  savedHere: true,
  state: 'confirmed',
  localCopy: 'current',
};
const mockDailyRecordRepositoryPort = vi.mocked(buildMockDailyRecordRepository());
mockDailyRecordRepositoryPort.save.mockResolvedValue(confirmedWrite);
mockDailyRecordRepositoryPort.updatePartial.mockResolvedValue(confirmedWrite);
const repositories = createRepositoryContainer({ dailyRecord: mockDailyRecordRepositoryPort });

vi.mock('@/utils/dateCoreUtils', async () => {
  const actual = await vi.importActual('@/utils/dateCoreUtils');
  return {
    ...actual,
    getTodayISO: () => '2025-12-27',
  };
});

vi.mock('@/context/VersionContext', () => ({
  useVersion: () => ({
    checkVersion: vi.fn(),
    currentVersion: 1,
    isOutdated: false,
  }),
}));

const mockExecuteSyncDailyRecord = vi.hoisted(() => vi.fn());

vi.mock('@/application/daily-record/syncDailyRecordUseCase', () => ({
  executeSyncDailyRecord: mockExecuteSyncDailyRecord,
}));

import { UIProvider } from '@/context/UIContext';

const createDeferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const createWrapper = () => {
  const { wrapper } = createQueryClientTestWrapper({
    wrapChildren: children => (
      <RepositoryProvider value={repositories}>
        <UIProvider>{children}</UIProvider>
      </RepositoryProvider>
    ),
  });
  return wrapper;
};

describe('useDailyRecordSyncQuery', () => {
  const mockDate = '2025-12-27';
  const mockRecord: DailyRecord = DataFactory.createMockDailyRecord(mockDate, {
    beds: {},
    lastUpdated: '2026-01-01T00:00:00.000Z',
    discharges: [],
    transfers: [],
    cma: [],
    nurses: [],
    activeExtraBeds: [],
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    mockExecuteSyncDailyRecord.mockResolvedValue({
      success: true,
      data: { date: mockDate, outcome: 'clean', record: null },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const buildReadResult = (record: DailyRecord | null) => ({
    serverConfirmed: false,
    date: mockDate,
    record,
    source: record ? ('indexeddb' as const) : ('not_found' as const),
    compatibilityTier: 'none' as const,
    compatibilityIntensity: 'none' as const,
    migrationRulesApplied: [],
    consistencyState: record ? ('local_only' as const) : ('missing' as const),
    sourceOfTruth: record ? ('local' as const) : ('none' as const),
    retryability: 'not_applicable' as const,
    recoveryAction: 'none' as const,
    conflictSummary: null,
    observabilityTags: ['daily_record', 'read'],
    repairApplied: false,
  });

  const buildUnavailableReadResult = () => ({
    ...buildReadResult(null),
    consistencyState: 'unavailable' as const,
    retryability: 'automatic_retry' as const,
    recoveryAction: 'defer_remote_sync' as const,
    observabilityTags: ['daily_record', 'read', 'remote_unavailable'],
    userSafeMessage: 'No se pudo consultar el registro remoto.',
  });

  it('should fetch the record on mount', async () => {
    mockDailyRecordRepositoryPort.getForDateWithMeta.mockResolvedValue(buildReadResult(mockRecord));

    const { result } = renderHook(() => useDailyRecordSyncQuery(mockDate, 'ready'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.record).toEqual(mockRecord);
    });

    expect(mockDailyRecordRepositoryPort.getForDateWithMeta).toHaveBeenCalledWith(mockDate, false);

    await waitFor(() => {
      expect(mockDailyRecordRepositoryPort.getForDateWithMeta).toHaveBeenCalledWith(mockDate, true);
    });
  });

  it('keeps local data visible before deferred remote hydration completes', async () => {
    mockDailyRecordRepositoryPort.getForDateWithMeta.mockImplementation(
      async (_date, syncFromRemote) => buildReadResult(syncFromRemote ? null : mockRecord)
    );

    const { result } = renderHook(() => useDailyRecordSyncQuery(mockDate, 'local_only'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.record).toEqual(mockRecord);
    });

    expect(mockDailyRecordRepositoryPort.getForDateWithMeta).toHaveBeenCalledWith(mockDate, false);
  });

  it('promotes a local miss immediately without waiting for idle or duplicating recovery', async () => {
    const idle = vi.fn(() => 1);
    vi.stubGlobal('requestIdleCallback', idle);
    vi.stubGlobal('cancelIdleCallback', vi.fn());
    const remote =
      createDeferred<
        import('@/services/repositories/contracts/dailyRecordQueries').DailyRecordReadResult
      >();
    mockDailyRecordRepositoryPort.getForDateWithMeta.mockImplementation(
      async (_date, syncFromRemote) => (syncFromRemote ? remote.promise : buildReadResult(null))
    );
    const { result } = renderHook(() => useDailyRecordSyncQuery(mockDate, 'ready'), {
      wrapper: createWrapper(),
    });
    await waitFor(() =>
      expect(mockDailyRecordRepositoryPort.getForDateWithMeta).toHaveBeenCalledWith(mockDate, true)
    );
    expect(idle).toHaveBeenCalled(); // Deliberately never execute its callback.
    expect(result.current.bootstrapPhase).toBe('remote_record_bootstrapping');
    expect(mockExecuteSyncDailyRecord).not.toHaveBeenCalled();
    await act(async () =>
      remote.resolve({
        ...buildReadResult(null),
        serverConfirmed: true,
        conflictSummary: { kind: 'remote_missing', sourceOfTruth: 'none' },
      })
    );
    await waitFor(() => expect(result.current.bootstrapPhase).toBe('confirmed_empty'));
    expect(mockExecuteSyncDailyRecord).not.toHaveBeenCalled();
    expect(
      mockDailyRecordRepositoryPort.getForDateWithMeta.mock.calls.filter(([, remote]) => remote)
    ).toHaveLength(1);
  });

  it('cancels deferred idle hydration without a duplicate remote read once the live listener confirms the day', async () => {
    const cancelIdle = vi.fn();
    const idle = vi.fn(() => 42);
    vi.stubGlobal('requestIdleCallback', idle);
    vi.stubGlobal('cancelIdleCallback', cancelIdle);
    let emitSnapshot:
      | ((
          result: import('@/services/repositories/contracts/dailyRecordQueries').DailyRecordReadResult
        ) => void)
      | undefined;
    mockDailyRecordRepositoryPort.subscribeDetailed.mockImplementation((_date, cb) => {
      emitSnapshot = cb;
      return vi.fn();
    });
    mockDailyRecordRepositoryPort.getForDateWithMeta.mockResolvedValue(buildReadResult(mockRecord));

    const { result } = renderHook(() => useDailyRecordSyncQuery(mockDate, 'ready'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.record).toEqual(mockRecord));
    expect(idle).toHaveBeenCalledTimes(1);

    await act(async () => {
      emitSnapshot?.({
        ...buildReadResult(mockRecord),
        source: 'firestore',
        serverConfirmed: true,
        consistencyState: 'remote_authoritative',
        sourceOfTruth: 'remote',
      });
    });

    await waitFor(() => expect(cancelIdle).toHaveBeenCalledWith(42));
    // Server already confirmed via live subscription: no redundant point read needed.
    expect(
      mockDailyRecordRepositoryPort.getForDateWithMeta.mock.calls.filter(
        ([, fromRemote]) => fromRemote
      )
    ).toHaveLength(0);
  });

  it('should handle updates via saveAndUpdate', async () => {
    mockDailyRecordRepositoryPort.getForDateWithMeta.mockResolvedValue(buildReadResult(mockRecord));

    const { result } = renderHook(() => useDailyRecordSyncQuery(mockDate, 'ready'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.record).not.toBeNull());

    const updatedRecord = { ...mockRecord, lastUpdated: '2026-01-01T00:00:01.000Z' };
    await act(async () => {
      await result.current.saveAndUpdate(updatedRecord);
    });

    expect(mockDailyRecordRepositoryPort.save).toHaveBeenCalledWith(
      updatedRecord,
      updatedRecord.lastUpdated,
      expect.objectContaining({ authoringSession: expect.objectContaining({ ownerKey: null }) })
    );
  });

  it('preserves a stale whole-save writer base when the displayed note was refreshed at the same timestamp', async () => {
    const patient = DataFactory.createMockPatient('R1', { medicalHandoffNote: '' });
    const refreshed = { ...mockRecord, beds: { R1: patient } };
    const baseRecord = structuredClone(refreshed);
    baseRecord.beds.R1.medicalHandoffNote = 'Nota descartada';
    mockDailyRecordRepositoryPort.getForDateWithMeta.mockResolvedValue(buildReadResult(refreshed));
    const { result } = renderHook(() => useDailyRecordSyncQuery(mockDate, 'ready'), {
      wrapper: createWrapper(),
    });
    await waitFor(() => expect(result.current.record).toEqual(refreshed));
    const updatedRecord = { ...baseRecord, handoffNovedadesDayShift: 'Edición independiente' };
    await act(async () => {
      await result.current.saveAndUpdate(updatedRecord, baseRecord);
    });
    expect(mockDailyRecordRepositoryPort.save).toHaveBeenCalledWith(
      updatedRecord,
      baseRecord.lastUpdated,
      expect.objectContaining({ baseRecord })
    );
  });

  it('refreshes with one remote read of the day, published through its query', async () => {
    mockDailyRecordRepositoryPort.getForDateWithMeta.mockResolvedValue(buildReadResult(mockRecord));
    mockExecuteSyncDailyRecord.mockImplementationOnce(
      async ({ date, read }: { date: string; read: (date: string) => Promise<unknown> }) => {
        await read(date);
        return { status: 'success', data: { record: mockRecord }, issues: [] };
      }
    );

    const { result } = renderHook(() => useDailyRecordSyncQuery(mockDate, 'ready'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.record).not.toBeNull());
    mockDailyRecordRepositoryPort.getForDateWithMeta.mockClear();

    result.current.refresh();

    await waitFor(() => {
      expect(mockExecuteSyncDailyRecord).toHaveBeenCalledWith(
        expect.objectContaining({ date: mockDate, read: expect.any(Function) })
      );
    });
    await waitFor(() =>
      expect(mockDailyRecordRepositoryPort.getForDateWithMeta).toHaveBeenCalledTimes(1)
    );
    await new Promise(resolve => setTimeout(resolve, 20));
    // No second read after the refresh: its read already reached the census.
    expect(mockDailyRecordRepositoryPort.getForDateWithMeta).toHaveBeenCalledTimes(1);
    expect(mockDailyRecordRepositoryPort.getForDateWithMeta).toHaveBeenCalledWith(mockDate, true);
  });

  it.each(['unmount', 'owner change', 'same session'])(
    'publishes refresh feedback only for an active session (%s)',
    async transition => {
      const { dailyRecordObservability } =
        await import('@/services/repositories/dailyRecordOperationalTelemetry');
      const report = vi.spyOn(dailyRecordObservability, 'recordOutcome');
      const ownerKey = 'hhr_session_owner_v1';
      const initial = localStorage.getItem(ownerKey);
      try {
        mockDailyRecordRepositoryPort.getForDateWithMeta.mockResolvedValue(
          buildReadResult(mockRecord)
        );

        const deferredRefresh = createDeferred<{ success: boolean; data: unknown }>();
        mockExecuteSyncDailyRecord.mockImplementationOnce(() => deferredRefresh.promise);

        const { result, unmount } = renderHook(() => useDailyRecordSyncQuery(mockDate, 'ready'), {
          wrapper: createWrapper(),
        });

        await waitFor(() => expect(result.current.record).not.toBeNull());
        mockDailyRecordRepositoryPort.getForDateWithMeta.mockClear();

        result.current.refresh();
        if (transition === 'unmount') unmount();
        else if (transition === 'owner change') localStorage.setItem(ownerKey, 'user:second');

        await act(async () => {
          deferredRefresh.resolve({
            success: true,
            data: { date: mockDate, outcome: 'clean', record: mockRecord },
          });

          await deferredRefresh.promise;
        });
        expect(mockDailyRecordRepositoryPort.getForDateWithMeta).not.toHaveBeenCalled();
        expect(report.mock.calls.some(([name]) => name === 'refresh_daily_record')).toBe(
          transition === 'same session'
        );
      } finally {
        report.mockRestore();
        if (initial === null) localStorage.removeItem(ownerKey);
        else localStorage.setItem(ownerKey, initial);
      }
    }
  );

  it('forces a recovery sync once when today loads as empty', async () => {
    // Simulate a state where no record is found but remote hasn't confirmed missing
    // (e.g. temporarily_unavailable -> triggers remote_record_bootstrapping phase)
    mockDailyRecordRepositoryPort.getForDateWithMeta.mockResolvedValue(
      buildUnavailableReadResult()
    );

    renderHook(() => useDailyRecordSyncQuery(mockDate, 'ready'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(mockExecuteSyncDailyRecord).toHaveBeenCalledWith(
        expect.objectContaining({ date: mockDate })
      );
    });
  });

  it('does not attempt today-empty recovery while the runtime is local_only', async () => {
    mockDailyRecordRepositoryPort.getForDateWithMeta.mockResolvedValue(buildReadResult(null));

    renderHook(() => useDailyRecordSyncQuery(mockDate, 'local_only'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(mockDailyRecordRepositoryPort.getForDateWithMeta).toHaveBeenCalledWith(
        mockDate,
        false
      );
    });

    expect(mockExecuteSyncDailyRecord).not.toHaveBeenCalled();
  });

  it('retries remote hydration when the runtime becomes ready after an initial local-empty read', async () => {
    mockDailyRecordRepositoryPort.getForDateWithMeta.mockImplementation(
      async (_date, syncFromRemote) => buildReadResult(syncFromRemote ? mockRecord : null)
    );

    const { result, rerender } = renderHook(
      ({ remoteSyncStatus }: { remoteSyncStatus: 'local_only' | 'ready' }) =>
        useDailyRecordSyncQuery(mockDate, remoteSyncStatus),
      {
        initialProps: { remoteSyncStatus: 'local_only' } as {
          remoteSyncStatus: 'local_only' | 'ready';
        },
        wrapper: createWrapper(),
      }
    );

    await waitFor(() => {
      expect(mockDailyRecordRepositoryPort.getForDateWithMeta).toHaveBeenCalledWith(
        mockDate,
        false
      );
    });
    expect(result.current.record).toBeNull();

    rerender({ remoteSyncStatus: 'ready' });

    await waitFor(() => {
      expect(mockDailyRecordRepositoryPort.getForDateWithMeta).toHaveBeenCalledWith(mockDate, true);
      expect(result.current.record).toEqual(mockRecord);
    });
  });

  it('retries automatically after an initial temporarily unavailable remote read', async () => {
    // First read returns unavailable, triggering recovery via executeSyncDailyRecord
    mockDailyRecordRepositoryPort.getForDateWithMeta.mockResolvedValue(
      buildUnavailableReadResult()
    );

    mockExecuteSyncDailyRecord.mockResolvedValue({
      success: true,
      data: { date: mockDate, outcome: 'clean', record: mockRecord },
    });

    renderHook(() => useDailyRecordSyncQuery(mockDate, 'ready'), {
      wrapper: createWrapper(),
    });

    // Recovery sync is triggered because bootstrapPhase is remote_record_timeout
    await waitFor(
      () => {
        expect(mockExecuteSyncDailyRecord).toHaveBeenCalledWith(
          expect.objectContaining({ date: mockDate })
        );
      },
      { timeout: 2_500 }
    );
  }, 4_000);
});
