// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { focusManager, onlineManager } from '@tanstack/react-query';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { useMinsalStats } from '@/features/analytics/hooks/useMinsalStats';
import { DAILY_RECORD_STORE_CHANGED_EVENT } from '@/services/storage/indexeddb/indexedDbRecordEvents';
import {
  createQueryClientTestWrapper,
  alwaysRefetchDefaults,
} from '@/tests/utils/queryClientTestUtils';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { MinsalStatistics } from '@/types/domain/minsal';

const mockFetchRecordsRangeSorted = vi.fn();
const mockSyncRecordsRange = vi.fn();
const mockCalculateMinsalStats = vi.fn();
const mockFilterRecordsByDateRange = vi.fn();
const mockGetDateRangeFromPreset = vi.fn();
const mockCallable = vi.fn();
const mockGetFunctionsInstance = vi.fn();
const mockFetchReclassifications = vi.fn();
const mockSaveReclassification = vi.fn();

vi.mock('@/services/repositories/recordQueryService', () => ({
  fetchRecordsRangeSorted: (...args: unknown[]) => mockFetchRecordsRangeSorted(...args),
  syncRecordsRange: (...args: unknown[]) => mockSyncRecordsRange(...args),
}));

vi.mock('@/features/analytics/services/minsalStatsCalculator', () => ({
  calculateMinsalStats: (...args: unknown[]) => mockCalculateMinsalStats(...args),
  filterRecordsByDateRange: (...args: unknown[]) => mockFilterRecordsByDateRange(...args),
  getDateRangeFromPreset: (...args: unknown[]) => mockGetDateRangeFromPreset(...args),
}));

vi.mock('@/services/firebase-runtime/firebaseConfig', () => ({
  getFunctionsInstance: (...args: unknown[]) => mockGetFunctionsInstance(...args),
  getRegionalFunctionsInstance: (...args: unknown[]) => mockGetFunctionsInstance(...args),
}));

vi.mock('firebase/functions', () => ({
  httpsCallable: () => mockCallable,
}));

vi.mock('@/features/analytics/services/analyticsSpecialtyReclassificationService', () => ({
  fetchAnalyticsSpecialtyReclassifications: (...args: unknown[]) =>
    mockFetchReclassifications(...args),
  saveAnalyticsSpecialtyReclassification: (...args: unknown[]) => mockSaveReclassification(...args),
}));

const buildStats = (overrides?: Partial<MinsalStatistics>): MinsalStatistics => ({
  periodStart: '2026-03-01',
  periodEnd: '2026-03-31',
  totalDays: 31,
  calendarDays: 31,
  diasCamaDisponibles: 558,
  diasCamaOcupados: 390,
  tasaOcupacion: 69.9,
  promedioDiasEstada: 4.2,
  egresosTotal: 40,
  egresosVivos: 36,
  egresosFallecidos: 2,
  egresosTraslados: 2,
  mortalidadHospitalaria: 5,
  indiceRotacion: 2.1,
  pacientesActuales: 13,
  camasOcupadas: 13,
  camasBloqueadas: 0,
  camasDisponibles: 18,
  camasLibres: 5,
  tasaOcupacionActual: 72.2,
  porEspecialidad: [],
  ...overrides,
});

describe('useMinsalStats', () => {
  const createWrapper = () =>
    createQueryClientTestWrapper({
      config: {
        defaultOptions: {
          queries: {
            retry: false,
            retryDelay: 0,
            gcTime: 0,
            staleTime: 0,
          },
        },
      },
    }).wrapper;

  beforeEach(() => {
    vi.resetAllMocks();
    mockGetDateRangeFromPreset.mockReturnValue({
      startDate: '2026-03-01',
      endDate: '2026-03-31',
    });
    mockGetFunctionsInstance.mockResolvedValue({});
    mockFetchReclassifications.mockResolvedValue([]);
    mockSaveReclassification.mockResolvedValue(undefined);
    mockFilterRecordsByDateRange.mockImplementation(
      (records: DailyRecord[], startDate: string, endDate: string) =>
        records.filter(record => record.date >= startDate && record.date <= endDate)
    );
  });

  it('retains displayed statistics and reports a failed local refresh', async () => {
    const local = [{ date: '2026-03-31' } as DailyRecord];
    const stats = buildStats();
    mockFetchRecordsRangeSorted.mockResolvedValue(local);
    mockSyncRecordsRange.mockResolvedValue([]);
    mockCalculateMinsalStats.mockReturnValue(stats);
    mockCallable.mockResolvedValue({ data: buildStats({ tasaOcupacion: 0 }) });
    const { result } = renderHook(() => useMinsalStats('lastMonth'), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.stats).toEqual(stats));
    mockFetchRecordsRangeSorted.mockRejectedValue(new Error('synthetic local failure'));
    await act(async () => {
      await result.current.refresh();
    });
    await waitFor(() => expect(result.current.error).toBe('synthetic local failure'));
    expect(result.current.allRecords).toEqual(local);
    expect(result.current.stats).toEqual(stats);
  });

  it('keeps known records and retries a failed remote range instead of accepting a partial success', async () => {
    const local = [{ date: '2026-03-31' } as DailyRecord];
    mockFetchRecordsRangeSorted.mockResolvedValue(local);
    mockSyncRecordsRange
      .mockResolvedValueOnce([])
      .mockRejectedValue(new Error('synthetic remote failure'));
    mockCalculateMinsalStats.mockReturnValue(buildStats());
    mockCallable.mockResolvedValue({ data: buildStats() });
    const { result } = renderHook(() => useMinsalStats('lastMonth'), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.allRecords).toEqual(local));
    await act(async () => {
      await result.current.refresh();
    });
    await waitFor(() => expect(result.current.error).toBe('synthetic remote failure'));
    expect(result.current.allRecords).toEqual(local);
    const attempts = mockSyncRecordsRange.mock.calls.length;
    focusManager.setFocused(false);
    act(() => {
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(mockSyncRecordsRange.mock.calls.length).toBeGreaterThan(attempts));
    expect(result.current.allRecords).toEqual(local);
  });

  it('prefers local synchronized stats over mismatched remote stats', async () => {
    const localRecords = [{ date: '2026-03-31' } as DailyRecord];
    const localStats = buildStats({ tasaOcupacion: 69.9 });
    const remoteStats = buildStats({ tasaOcupacion: 30.1 });

    mockFetchRecordsRangeSorted.mockResolvedValue(localRecords);
    mockSyncRecordsRange.mockResolvedValue([]);
    mockCalculateMinsalStats.mockReturnValue(localStats);
    mockCallable.mockResolvedValue({ data: remoteStats });

    const { result } = renderHook(() => useMinsalStats('lastMonth'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.stats).not.toBeNull());

    expect(result.current.stats?.tasaOcupacion).toBe(69.9);
    expect(result.current.allRecords).toHaveLength(1);
    expect(mockCalculateMinsalStats).toHaveBeenCalledWith(
      localRecords,
      '2026-03-01',
      '2026-03-31',
      { specialtyReclassifications: [] }
    );
    // The screen does not wait for, nor ask, the server calculation it would not show.
    expect(result.current.isLoading).toBe(false);
    expect(mockCallable).not.toHaveBeenCalled();
  });

  it('uses persisted specialty reclassifications locally without asking the server', async () => {
    const localRecords = [{ date: '2026-03-31' } as DailyRecord];
    const localStats = buildStats({ tasaOcupacion: 69.9 });
    const options = {
      specialtyGroupingMode: 'group-other' as const,
      specialtyReclassifications: [
        {
          date: '2026-03-31',
          movementKind: 'discharge' as const,
          movementId: 'd-1',
          specialty: 'Cirugía',
        },
      ],
    };
    const persistedReclassifications = [
      {
        date: '2026-03-31',
        movementKind: 'discharge' as const,
        movementId: 'd-1',
        specialty: 'Cirugía',
      },
      {
        date: '2026-02-28',
        movementKind: 'transfer' as const,
        movementId: 't-previous',
        specialty: 'Medicina Interna',
      },
    ];

    mockFetchRecordsRangeSorted.mockResolvedValue(localRecords);
    mockSyncRecordsRange.mockResolvedValue([]);
    mockFetchReclassifications.mockResolvedValue(persistedReclassifications);
    mockCalculateMinsalStats.mockReturnValue(localStats);
    mockCallable.mockResolvedValue({ data: buildStats({ tasaOcupacion: 30.1 }) });

    const { result } = renderHook(() => useMinsalStats('lastMonth', options), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.stats).not.toBeNull());

    expect(mockCalculateMinsalStats).toHaveBeenCalledWith(
      localRecords,
      '2026-03-01',
      '2026-03-31',
      {
        specialtyGroupingMode: 'group-other',
        specialtyReclassifications: persistedReclassifications,
      }
    );
    expect(result.current.reclassifications).toEqual([persistedReclassifications[0]]);
    expect(mockFetchReclassifications).toHaveBeenCalledWith(
      '2026-01-29',
      '2026-04-14',
      'hanga_roa'
    );
    // Local records cover the range, so the server calculation would never be shown.
    expect(mockCallable).not.toHaveBeenCalled();
  });

  it('sends only server-owned options when the server calculation is the one shown', async () => {
    mockFetchRecordsRangeSorted.mockResolvedValue([]);
    mockSyncRecordsRange.mockResolvedValue([]);
    mockCalculateMinsalStats.mockReturnValue(null);
    mockCallable.mockResolvedValue({ data: buildStats({ tasaOcupacion: 30.1 }) });
    const options = {
      specialtyGroupingMode: 'group-other' as const,
      specialtyReclassifications: [
        {
          date: '2026-03-31',
          movementKind: 'discharge' as const,
          movementId: 'd-1',
          specialty: 'Cirugía',
        },
      ],
    };

    const { result } = renderHook(() => useMinsalStats('lastMonth', options), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.stats?.tasaOcupacion).toBe(30.1));
    expect(mockCallable).toHaveBeenCalledExactlyOnceWith({
      hospitalId: 'hanga_roa',
      startDate: '2026-03-01',
      endDate: '2026-03-31',
      options: {
        specialtyGroupingMode: 'group-other',
      },
    });
  });

  it('asks the server when the local records cannot be read', async () => {
    mockFetchRecordsRangeSorted.mockRejectedValue(new Error('synthetic local failure'));
    mockCallable.mockResolvedValue({ data: buildStats({ tasaOcupacion: 44.4 }) });

    const { result } = renderHook(() => useMinsalStats('lastMonth'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.stats?.tasaOcupacion).toBe(44.4));
    expect(mockCallable).toHaveBeenCalledTimes(1);
  });

  it('falls back to remote stats when there is no synchronized local range data', async () => {
    const remoteStats = buildStats({ tasaOcupacion: 61.4, pacientesActuales: 11 });

    mockFetchRecordsRangeSorted.mockResolvedValue([]);
    mockSyncRecordsRange.mockResolvedValue([]);
    mockCalculateMinsalStats.mockReturnValue(null);
    mockCallable.mockResolvedValue({ data: remoteStats });

    const { result } = renderHook(() => useMinsalStats('lastMonth'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.stats).not.toBeNull());

    expect(result.current.stats?.tasaOcupacion).toBe(61.4);
    expect(result.current.stats?.pacientesActuales).toBe(11);
    expect(result.current.allRecords).toEqual([]);
  });

  it('refreshes the active local range when a local record changes inside that range', async () => {
    const initialRecords = [{ date: '2026-03-31' } as DailyRecord];
    const refreshedRecords = [
      { date: '2026-03-31' } as DailyRecord,
      { date: '2026-03-14' } as DailyRecord,
    ];

    mockFetchRecordsRangeSorted
      .mockResolvedValueOnce(initialRecords)
      .mockResolvedValueOnce(refreshedRecords);
    mockSyncRecordsRange.mockResolvedValue([]);
    mockCalculateMinsalStats
      .mockReturnValueOnce(buildStats({ pacientesActuales: 13 }))
      .mockReturnValueOnce(buildStats({ pacientesActuales: 14 }));
    mockCallable.mockResolvedValue({ data: buildStats({ tasaOcupacion: 30.1 }) });

    const { result } = renderHook(() => useMinsalStats('lastMonth'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.allRecords).toEqual(initialRecords);
    });

    await act(async () => {
      window.dispatchEvent(
        new CustomEvent(DAILY_RECORD_STORE_CHANGED_EVENT, {
          detail: { operation: 'save', dates: ['2026-03-14'] },
        })
      );
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(result.current.allRecords).toEqual(refreshedRecords);
    });

    expect(result.current.stats?.pacientesActuales).toBe(14);
    expect(mockFetchRecordsRangeSorted).toHaveBeenCalledTimes(2);
    expect(mockFetchRecordsRangeSorted).toHaveBeenNthCalledWith(1, '2026-01-29', '2026-04-14');
    expect(mockFetchRecordsRangeSorted).toHaveBeenNthCalledWith(2, '2026-01-29', '2026-04-14');
    expect(mockCallable).not.toHaveBeenCalled();
  });

  it('ignores local record changes outside the active range', async () => {
    const initialRecords = [{ date: '2026-03-31' } as DailyRecord];

    mockFetchRecordsRangeSorted.mockResolvedValue(initialRecords);
    mockSyncRecordsRange.mockResolvedValue([]);
    mockCalculateMinsalStats.mockReturnValue(buildStats({ pacientesActuales: 13 }));
    mockCallable.mockResolvedValue({ data: buildStats({ tasaOcupacion: 30.1 }) });

    const { result } = renderHook(() => useMinsalStats('lastMonth'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.allRecords).toEqual(initialRecords);
    });

    await act(async () => {
      window.dispatchEvent(
        new CustomEvent(DAILY_RECORD_STORE_CHANGED_EVENT, {
          detail: { operation: 'save', dates: ['2026-04-20'] },
        })
      );
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(result.current.allRecords).toEqual(initialRecords);
    });

    expect(mockFetchRecordsRangeSorted).toHaveBeenCalledTimes(1);
    expect(mockCallable).not.toHaveBeenCalled();

    // A record saved inside the post-period backdating window (Apr 1 for Mar 1-31) refreshes March.
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent(DAILY_RECORD_STORE_CHANGED_EVENT, {
          detail: { operation: 'save', dates: ['2026-04-01'] },
        })
      );
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(mockFetchRecordsRangeSorted).toHaveBeenCalledTimes(2);
    });
  });

  describe('remote range sync', () => {
    const storeChanged = (date: string) =>
      window.dispatchEvent(
        new CustomEvent(DAILY_RECORD_STORE_CHANGED_EVENT, {
          detail: { operation: 'save', dates: [date] },
        })
      );
    const settle = () =>
      act(async () => {
        await new Promise(resolve => setTimeout(resolve, 50));
      });

    beforeEach(() => {
      // A range with days that have no census never looks complete locally.
      mockFetchRecordsRangeSorted.mockResolvedValue([{ date: '2026-03-31' } as DailyRecord]);
      // Storing synced records fires the store-change event, as saveRecordsStrict does.
      mockSyncRecordsRange.mockImplementation(async () => {
        storeChanged('2026-03-14');
        return [{ date: '2026-03-14' } as DailyRecord];
      });
      mockCalculateMinsalStats.mockReturnValue(buildStats());
      mockCallable.mockResolvedValue({ data: buildStats() });
    });

    it('syncs an incomplete range once instead of looping on its own store events', async () => {
      renderHook(() => useMinsalStats('lastMonth'), { wrapper: createWrapper() });
      await waitFor(() => expect(mockSyncRecordsRange).toHaveBeenCalled());
      await settle();
      // Another tab broadcasting a change inside the range does not trigger another download.
      await act(async () => {
        storeChanged('2026-03-20');
      });
      await settle();
      expect(mockSyncRecordsRange).toHaveBeenCalledTimes(1);
    });

    it('refreshes CUDYR for a fully cached range only on request, once for a double click', async () => {
      const date = '2026-03-31';
      const paddedEndDate = '2026-04-14';
      // 76 calendar days covering 2026-01-29 through 2026-04-14 (previous period + March + 14-day lookahead).
      const local = Array.from({ length: 76 }, (_, i) => ({
        date: new Date(Date.UTC(2026, 3, 14 - i)).toISOString().slice(0, 10),
      })) as DailyRecord[];
      const corrected = { date, cudyrUpdatedAt: '2026-04-02T20:00:00Z' };
      mockFetchRecordsRangeSorted.mockResolvedValue(local);
      mockSyncRecordsRange.mockResolvedValue([corrected]);
      const { result } = renderHook(() => useMinsalStats('lastMonth'), {
        wrapper: createWrapper(),
      });
      await waitFor(() => expect(result.current.allRecords).toHaveLength(31));
      expect(mockSyncRecordsRange).not.toHaveBeenCalled();
      await act(async () => {
        await Promise.all([result.current.refresh(), result.current.refresh()]);
      });
      expect(mockSyncRecordsRange).toHaveBeenCalledTimes(1);
      expect(mockSyncRecordsRange).toHaveBeenCalledWith(expect.any(String), paddedEndDate, {
        requireServer: true,
      });
      await waitFor(() => expect(result.current.allRecords[0]).toEqual(corrected));
      expect(result.current.allRecords).toHaveLength(31);
    });

    it('still asks the server again on a manual refresh', async () => {
      const { result } = renderHook(() => useMinsalStats('lastMonth'), {
        wrapper: createWrapper(),
      });
      await waitFor(() => expect(mockSyncRecordsRange).toHaveBeenCalledTimes(1));
      await settle();
      await act(async () => {
        await result.current.refresh();
      });
      await settle();
      expect(mockSyncRecordsRange).toHaveBeenCalledTimes(2);
    });
  });

  describe('local rescans and tab visibility', () => {
    const records = [{ date: '2026-03-31' } as DailyRecord];
    const storeChanged = (date: string) =>
      window.dispatchEvent(
        new CustomEvent(DAILY_RECORD_STORE_CHANGED_EVENT, {
          detail: { operation: 'save', dates: [date] },
        })
      );
    const settle = () =>
      act(async () => {
        await new Promise(resolve => setTimeout(resolve, 50));
      });

    beforeEach(() => {
      mockFetchRecordsRangeSorted.mockResolvedValue(records);
      mockSyncRecordsRange.mockResolvedValue([]);
      mockCalculateMinsalStats.mockReturnValue(buildStats());
    });

    it('only marks the range stale in a hidden tab and rescans once on return', async () => {
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      const { result } = renderHook(() => useMinsalStats('lastMonth'), {
        wrapper: createWrapper(),
      });
      await waitFor(() => expect(result.current.allRecords).toEqual(records));
      const readsBefore = mockFetchRecordsRangeSorted.mock.calls.length;
      try {
        visibility.mockReturnValue('hidden');
        act(() => focusManager.setFocused(false));
        await act(async () => {
          ['2026-03-10', '2026-03-11', '2026-03-12'].forEach(storeChanged);
        });
        await settle();
        expect(mockFetchRecordsRangeSorted).toHaveBeenCalledTimes(readsBefore);

        visibility.mockReturnValue('visible');
        act(() => focusManager.setFocused(true));
        await waitFor(() =>
          expect(mockFetchRecordsRangeSorted).toHaveBeenCalledTimes(readsBefore + 1)
        );
      } finally {
        focusManager.setFocused(undefined);
        visibility.mockRestore();
      }
    });

    it('does not rescan the local days on a tab return when nothing changed', async () => {
      // Worst case: refetch even fresh data on every tab return, so only the
      // query's own options can prevent the extra read.
      const { queryClient, wrapper } = createQueryClientTestWrapper({
        config: { defaultOptions: alwaysRefetchDefaults },
      });
      const { result } = renderHook(() => useMinsalStats('lastMonth'), { wrapper });
      await waitFor(() => expect(result.current.allRecords).toEqual(records));
      const readsBefore = mockFetchRecordsRangeSorted.mock.calls.length;
      try {
        act(() => {
          focusManager.setFocused(false);
          focusManager.setFocused(true);
        });
        await settle();
        expect(mockFetchRecordsRangeSorted).toHaveBeenCalledTimes(readsBefore);
      } finally {
        focusManager.setFocused(undefined);
        queryClient.clear();
      }
    });
  });

  // 22:30 on November 30 in Rapa Nui is already December in UTC, Santiago and Auckland.
  it.each(['UTC', 'America/Santiago', 'Pacific/Easter', 'Pacific/Auckland'])(
    'opens the current-month preset on the hospital month on a device in %s',
    async zone => {
      const deviceZone = process.env.TZ;
      process.env.TZ = zone;
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-01T03:30:00.000Z'));
      try {
        mockFetchRecordsRangeSorted.mockResolvedValue([]);
        mockSyncRecordsRange.mockResolvedValue([]);
        mockCalculateMinsalStats.mockReturnValue(buildStats());
        mockCallable.mockResolvedValue({ data: buildStats() });
        const { result } = renderHook(() => useMinsalStats('lastMonth'), {
          wrapper: createWrapper(),
        });
        act(() => result.current.setPreset('currentMonth'));
        expect(result.current.dateRange).toEqual({ preset: 'currentMonth', currentYearMonth: 11 });
      } finally {
        vi.useRealTimers();
        if (deviceZone === undefined) delete process.env.TZ;
        else process.env.TZ = deviceZone;
      }
    }
  );

  describe('specialty reclassification read verification', () => {
    it('blocks Excel export and reports reclassificationsError when initial reclassification read fails, then recovers on refresh', async () => {
      const local = [{ date: '2026-03-31' } as DailyRecord];
      const reclassification = {
        date: '2026-03-31',
        movementKind: 'discharge' as const,
        movementId: 'd-1',
        specialty: 'Cirugía',
      };
      mockFetchRecordsRangeSorted.mockResolvedValue(local);
      mockSyncRecordsRange.mockResolvedValue([]);
      mockCalculateMinsalStats.mockReturnValue(buildStats());
      mockFetchReclassifications
        .mockRejectedValueOnce(new Error('synthetic reclassification read failure'))
        .mockRejectedValueOnce(new Error('synthetic reclassification read failure'))
        .mockResolvedValueOnce([reclassification]);

      const { result } = renderHook(() => useMinsalStats('lastMonth'), {
        wrapper: createWrapper(),
      });

      await waitFor(() =>
        expect(result.current.reclassificationsError).toBe(
          'synthetic reclassification read failure'
        )
      );
      expect(result.current.isReclassificationsVerified).toBe(false);
      expect(result.current.canExportExcel).toBe(false);
      expect(result.current.error).toBeNull();

      await act(async () => {
        await result.current.refresh();
      });

      await waitFor(() => expect(result.current.isReclassificationsVerified).toBe(true));
      expect(result.current.reclassificationsError).toBeNull();
      expect(result.current.canExportExcel).toBe(true);
      expect(result.current.reclassifications).toEqual([reclassification]);
    });

    it('enables Excel export when reclassification absence is confirmed as empty', async () => {
      const local = [{ date: '2026-03-31' } as DailyRecord];
      mockFetchRecordsRangeSorted.mockResolvedValue(local);
      mockSyncRecordsRange.mockResolvedValue([]);
      mockCalculateMinsalStats.mockReturnValue(buildStats());
      mockFetchReclassifications.mockResolvedValue([]);

      const { result } = renderHook(() => useMinsalStats('lastMonth'), {
        wrapper: createWrapper(),
      });

      await waitFor(() => expect(result.current.canExportExcel).toBe(true));
      expect(result.current.reclassificationsError).toBeNull();
      expect(result.current.isReclassificationsVerified).toBe(true);
      expect(result.current.reclassifications).toEqual([]);
    });

    it('blocks Excel export if a subsequent manual refresh fails to read reclassifications', async () => {
      const local = [{ date: '2026-03-31' } as DailyRecord];
      mockFetchRecordsRangeSorted.mockResolvedValue(local);
      mockSyncRecordsRange.mockResolvedValue([]);
      mockCalculateMinsalStats.mockReturnValue(buildStats());
      mockFetchReclassifications
        .mockResolvedValueOnce([])
        .mockRejectedValue(new Error('synthetic refresh read failure'));

      const { result } = renderHook(() => useMinsalStats('lastMonth'), {
        wrapper: createWrapper(),
      });

      await waitFor(() => expect(result.current.canExportExcel).toBe(true));

      await act(async () => {
        await result.current.refresh();
      });

      await waitFor(() =>
        expect(result.current.reclassificationsError).toBe('synthetic refresh read failure')
      );
      expect(result.current.isReclassificationsVerified).toBe(false);
      expect(result.current.canExportExcel).toBe(false);
    });

    it('keeps Excel export blocked while a post-save reclassification re-read is retrying after an initial failure', async () => {
      const local = [{ date: '2026-03-31' } as DailyRecord];
      const deferredRetry: { resolve?: (value: unknown) => void } = {};
      const retryPromise = new Promise(resolve => {
        deferredRetry.resolve = resolve;
      });
      const updatedReclassification = {
        date: '2026-03-31',
        movementKind: 'discharge' as const,
        movementId: 'd-1',
        specialty: 'Cirugía',
      };

      mockFetchRecordsRangeSorted.mockResolvedValue(local);
      mockSyncRecordsRange.mockResolvedValue([]);
      mockCalculateMinsalStats.mockReturnValue(buildStats());
      mockSaveReclassification.mockResolvedValue(undefined);
      mockFetchReclassifications
        .mockResolvedValueOnce([])
        .mockRejectedValueOnce(new Error('transient re-read failure'))
        .mockImplementationOnce(() => retryPromise);

      const { result } = renderHook(() => useMinsalStats('lastMonth'), {
        wrapper: createWrapper(),
      });

      await waitFor(() => expect(result.current.canExportExcel).toBe(true));

      let savePromise: Promise<void> | undefined;
      act(() => {
        savePromise = result.current.saveReclassification({
          date: '2026-03-31',
          movementKind: 'discharge',
          movementId: 'd-1',
          reportingSpecialty: 'Cirugía',
        });
      });

      await waitFor(() => expect(mockFetchReclassifications).toHaveBeenCalledTimes(3));
      expect(result.current.isReclassificationsVerified).toBe(false);
      expect(result.current.canExportExcel).toBe(false);

      await act(async () => {
        deferredRetry.resolve?.([updatedReclassification]);
        await savePromise;
      });

      await waitFor(() => expect(result.current.canExportExcel).toBe(true));
      expect(result.current.isReclassificationsVerified).toBe(true);
      expect(result.current.reclassifications).toEqual([updatedReclassification]);
    });

    it('refetches remote stats instead of reusing a stale cached aggregate when reclassifications recover after switching ranges', async () => {
      const staleRemoteStats = buildStats({
        porEspecialidad: [
          {
            specialty: 'Oftalmología',
            pacientesActuales: 0,
            egresos: 1,
            fallecidos: 0,
            traslados: 0,
            aerocardal: 0,
            fach: 0,
            diasOcupados: 1,
            contribucionRelativa: 100,
            tasaMortalidad: 0,
            promedioDiasEstada: 1,
            promedioDiasEstadaMinima: 1,
            promedioDiasEstadaMaxima: 1,
          },
        ],
      });
      const updatedRemoteStats = buildStats({
        porEspecialidad: [
          {
            specialty: 'Cirugía',
            pacientesActuales: 0,
            egresos: 1,
            fallecidos: 0,
            traslados: 0,
            aerocardal: 0,
            fach: 0,
            diasOcupados: 1,
            contribucionRelativa: 100,
            tasaMortalidad: 0,
            promedioDiasEstada: 1,
            promedioDiasEstadaMinima: 1,
            promedioDiasEstadaMaxima: 1,
          },
        ],
      });
      const recoveredReclassification = {
        date: '2026-03-31',
        movementKind: 'discharge' as const,
        movementId: 'd-1',
        specialty: 'Cirugía',
      };

      mockGetDateRangeFromPreset.mockImplementation((preset: string) =>
        preset === 'last7days'
          ? { startDate: '2026-03-25', endDate: '2026-03-31' }
          : { startDate: '2026-03-01', endDate: '2026-03-31' }
      );
      mockFetchRecordsRangeSorted.mockResolvedValue([]);
      mockSyncRecordsRange.mockResolvedValue([]);
      mockCalculateMinsalStats.mockReturnValue(null);
      mockFetchReclassifications.mockImplementation((start: string, end: string) => {
        if (start === '2026-01-29' && end === '2026-04-14') {
          const callsForRange = mockFetchReclassifications.mock.calls.filter(
            ([callStart, callEnd]) => callStart === '2026-01-29' && callEnd === '2026-04-14'
          ).length;
          if (callsForRange <= 2) {
            return Promise.reject(new Error('reclassifications temporarily unavailable'));
          }
          return Promise.resolve([recoveredReclassification]);
        }
        return Promise.resolve([]);
      });

      const deferredFreshRemote: { resolve?: (value: { data: MinsalStatistics }) => void } = {};
      const freshRemotePromise = new Promise<{ data: MinsalStatistics }>(resolve => {
        deferredFreshRemote.resolve = resolve;
      });
      let rangeACallCount = 0;
      mockCallable.mockImplementation((payload: { startDate: string }) => {
        if (payload.startDate === '2026-03-01') {
          rangeACallCount += 1;
          if (rangeACallCount === 1) {
            return Promise.resolve({ data: staleRemoteStats });
          }
          return freshRemotePromise;
        }
        return Promise.resolve({ data: buildStats({ periodStart: '2026-03-25' }) });
      });

      const wrapper = createQueryClientTestWrapper({
        config: {
          defaultOptions: {
            queries: {
              retry: false,
              retryDelay: 0,
            },
          },
        },
      }).wrapper;

      const { result } = renderHook(() => useMinsalStats('lastMonth'), { wrapper });

      await waitFor(() =>
        expect(result.current.stats?.porEspecialidad[0]?.specialty).toBe('Oftalmología')
      );
      expect(result.current.canExportExcel).toBe(false);

      act(() => {
        result.current.setPreset('last7days');
      });
      await waitFor(() => expect(result.current.stats?.periodStart).toBe('2026-03-25'));

      act(() => {
        result.current.setPreset('lastMonth');
      });

      await waitFor(() => expect(rangeACallCount).toBe(2));
      expect(result.current.canExportExcel).toBe(false);

      await act(async () => {
        deferredFreshRemote.resolve?.({ data: updatedRemoteStats });
      });

      await waitFor(() => expect(result.current.canExportExcel).toBe(true));
      expect(result.current.stats?.porEspecialidad[0]?.specialty).toBe('Cirugía');
    });

    it('keeps reclassificationsError active and Excel export blocked when retrying while offline', async () => {
      const local = [{ date: '2026-03-31' } as DailyRecord];
      mockFetchRecordsRangeSorted.mockResolvedValue(local);
      mockSyncRecordsRange.mockResolvedValue([]);
      mockCalculateMinsalStats.mockReturnValue(buildStats());
      mockFetchReclassifications.mockRejectedValue(new Error('network unavailable'));

      const { result } = renderHook(() => useMinsalStats('lastMonth'), {
        wrapper: createWrapper(),
      });

      await waitFor(() =>
        expect(result.current.reclassificationsError).toBe('network unavailable')
      );

      try {
        act(() => {
          onlineManager.setOnline(false);
        });

        await act(async () => {
          await result.current.refresh();
        });

        await waitFor(() => expect(result.current.isReclassificationsVerified).toBe(false));
        expect(result.current.reclassificationsError).toMatch(/Sin conexión/i);
        expect(result.current.canExportExcel).toBe(false);
      } finally {
        act(() => {
          onlineManager.setOnline(true);
        });
      }
    });

    it('cancels pre-save reads on an uncached overlapping range and re-reads after save settles', async () => {
      const local = [{ date: '2026-03-31' } as DailyRecord];
      const updatedReclassification = {
        date: '2026-03-31',
        movementKind: 'discharge' as const,
        movementId: 'd-1',
        specialty: 'Cirugía',
      };
      const deferredSave: { resolve?: () => void } = {};
      const deferredPreSaveRangeRead: { resolve?: (value: unknown) => void } = {};
      let serverHasCirugia = false;
      let range7Reads = 0;

      mockGetDateRangeFromPreset.mockImplementation((preset: string) =>
        preset === 'last7days'
          ? { startDate: '2026-03-25', endDate: '2026-03-31' }
          : { startDate: '2026-03-01', endDate: '2026-03-31' }
      );
      mockFetchRecordsRangeSorted.mockResolvedValue(local);
      mockSyncRecordsRange.mockResolvedValue([]);
      mockCalculateMinsalStats.mockReturnValue(buildStats());
      mockSaveReclassification.mockImplementation(
        () =>
          new Promise<void>(resolve => {
            deferredSave.resolve = () => {
              serverHasCirugia = true;
              resolve();
            };
          })
      );
      mockFetchReclassifications.mockImplementation((start: string, end: string) => {
        if (start === '2026-03-11' && end === '2026-04-14') {
          range7Reads += 1;
          if (range7Reads === 1) {
            return new Promise(resolve => {
              deferredPreSaveRangeRead.resolve = resolve;
            });
          }
          return Promise.resolve(serverHasCirugia ? [updatedReclassification] : []);
        }
        return Promise.resolve(serverHasCirugia ? [updatedReclassification] : []);
      });

      const wrapper = createQueryClientTestWrapper({
        config: {
          defaultOptions: {
            queries: {
              retry: false,
              retryDelay: 0,
            },
          },
        },
      }).wrapper;

      const { result } = renderHook(() => useMinsalStats('lastMonth'), { wrapper });
      await waitFor(() => expect(result.current.canExportExcel).toBe(true));

      let savePromise: Promise<void> | undefined;
      act(() => {
        savePromise = result.current.saveReclassification({
          date: '2026-03-31',
          movementKind: 'discharge',
          movementId: 'd-1',
          reportingSpecialty: 'Cirugía',
        });
      });

      act(() => {
        result.current.setPreset('last7days');
      });
      await waitFor(() => expect(range7Reads).toBe(1));
      expect(result.current.canExportExcel).toBe(false);

      await act(async () => {
        deferredSave.resolve?.();
        await savePromise;
      });
      // Resolve the cancelled pre-save read late to confirm it cannot overwrite post-save data.
      await act(async () => {
        deferredPreSaveRangeRead.resolve?.([]);
      });

      await waitFor(() => expect(result.current.canExportExcel).toBe(true));
      expect(range7Reads).toBe(2);
      expect(result.current.reclassifications).toEqual([updatedReclassification]);
    });

    it('re-reads reclassifications from the server even when save rejects after persisting', async () => {
      const local = [{ date: '2026-03-31' } as DailyRecord];
      const persistedReclassification = {
        date: '2026-03-31',
        movementKind: 'discharge' as const,
        movementId: 'd-1',
        specialty: 'Cirugía',
      };
      let serverPersisted = false;

      mockFetchRecordsRangeSorted.mockResolvedValue(local);
      mockSyncRecordsRange.mockResolvedValue([]);
      mockCalculateMinsalStats.mockReturnValue(buildStats());
      mockSaveReclassification.mockImplementation(async () => {
        serverPersisted = true;
        throw new Error('synthetic audit write failed');
      });
      mockFetchReclassifications.mockImplementation(async () =>
        serverPersisted ? [persistedReclassification] : []
      );

      const { result } = renderHook(() => useMinsalStats('lastMonth'), {
        wrapper: createWrapper(),
      });

      await waitFor(() => expect(result.current.canExportExcel).toBe(true));

      await act(async () => {
        await expect(
          result.current.saveReclassification({
            date: '2026-03-31',
            movementKind: 'discharge',
            movementId: 'd-1',
            reportingSpecialty: 'Cirugía',
          })
        ).rejects.toThrow('synthetic audit write failed');
      });

      await waitFor(() =>
        expect(result.current.reclassifications).toEqual([persistedReclassification])
      );
      expect(mockFetchReclassifications).toHaveBeenCalledTimes(2);
    });

    it('invokes calculateMinsalStats only once per manual refresh in remote-only mode', async () => {
      mockFetchRecordsRangeSorted.mockResolvedValue([]);
      mockSyncRecordsRange.mockResolvedValue([]);
      mockCalculateMinsalStats.mockReturnValue(null);
      mockFetchReclassifications.mockImplementation(
        () => new Promise(resolve => setTimeout(() => resolve([]), 5))
      );
      mockCallable.mockResolvedValue({ data: buildStats({ tasaOcupacion: 55.5 }) });

      const { result } = renderHook(() => useMinsalStats('lastMonth'), {
        wrapper: createWrapper(),
      });

      await waitFor(() => expect(result.current.canExportExcel).toBe(true));
      expect(mockCallable).toHaveBeenCalledTimes(1);

      await act(async () => {
        await result.current.refresh();
      });

      await waitFor(() => expect(result.current.canExportExcel).toBe(true));
      expect(mockCallable).toHaveBeenCalledTimes(2);
    });

    it('invokes calculateMinsalStats only once on refresh even when reclassification fails before local sync finishes', async () => {
      const deferredLocalRefresh: { resolve?: (value: DailyRecord[]) => void } = {};
      mockFetchRecordsRangeSorted.mockResolvedValueOnce([]).mockImplementationOnce(
        () =>
          new Promise<DailyRecord[]>(resolve => {
            deferredLocalRefresh.resolve = resolve;
          })
      );
      mockSyncRecordsRange.mockResolvedValue([]);
      mockCalculateMinsalStats.mockReturnValue(null);
      mockFetchReclassifications
        .mockResolvedValueOnce([])
        .mockRejectedValue(new Error('reclassifications unavailable'));
      mockCallable.mockResolvedValue({ data: buildStats({ tasaOcupacion: 55.5 }) });

      const { result } = renderHook(() => useMinsalStats('lastMonth'), {
        wrapper: createWrapper(),
      });

      await waitFor(() => expect(result.current.canExportExcel).toBe(true));
      expect(mockCallable).toHaveBeenCalledTimes(1);

      let refreshPromise: Promise<void> | undefined;
      act(() => {
        refreshPromise = result.current.refresh();
      });

      await waitFor(() =>
        expect(result.current.reclassificationsError).toBe('reclassifications unavailable')
      );
      expect(mockCallable).toHaveBeenCalledTimes(1);
      expect(result.current.canExportExcel).toBe(false);

      await act(async () => {
        deferredLocalRefresh.resolve?.([]);
        await refreshPromise;
      });

      await waitFor(() => expect(mockCallable).toHaveBeenCalledTimes(2));
      expect(result.current.canExportExcel).toBe(false);
    });

    it('invokes calculateMinsalStats only once on refresh after an initial reclassification failure and stale remote cache', async () => {
      const deferredLocalRefresh: { resolve?: (value: DailyRecord[]) => void } = {};
      mockFetchRecordsRangeSorted.mockResolvedValueOnce([]).mockImplementationOnce(
        () =>
          new Promise<DailyRecord[]>(resolve => {
            deferredLocalRefresh.resolve = resolve;
          })
      );
      mockSyncRecordsRange.mockResolvedValue([]);
      mockCalculateMinsalStats.mockReturnValue(null);
      mockFetchReclassifications.mockRejectedValue(new Error('reclassifications unavailable'));
      mockCallable.mockResolvedValue({ data: buildStats({ tasaOcupacion: 55.5 }) });

      const { result } = renderHook(() => useMinsalStats('lastMonth'), {
        wrapper: createWrapper(),
      });

      await waitFor(() => expect(result.current.stats?.tasaOcupacion).toBe(55.5));
      expect(mockCallable).toHaveBeenCalledTimes(1);
      expect(result.current.canExportExcel).toBe(false);

      let refreshPromise: Promise<void> | undefined;
      act(() => {
        refreshPromise = result.current.refresh();
      });

      await waitFor(() => expect(mockFetchReclassifications.mock.calls.length).toBeGreaterThan(2));
      expect(mockCallable).toHaveBeenCalledTimes(1);

      await act(async () => {
        deferredLocalRefresh.resolve?.([]);
        await refreshPromise;
      });

      await waitFor(() => expect(mockCallable).toHaveBeenCalledTimes(2));
      expect(result.current.canExportExcel).toBe(false);
    });

    it('still recalculates another range when returning to it while a manual refresh on a different range is in flight', async () => {
      const deferred7dRefresh: { resolve?: (value: DailyRecord[]) => void } = {};
      const stale30dStats = buildStats({
        porEspecialidad: [
          {
            specialty: 'Oftalmología',
            pacientesActuales: 0,
            egresos: 1,
            fallecidos: 0,
            traslados: 0,
            aerocardal: 0,
            fach: 0,
            diasOcupados: 1,
            contribucionRelativa: 100,
            tasaMortalidad: 0,
            promedioDiasEstada: 1,
          },
        ],
      });
      const updated30dStats = buildStats({
        porEspecialidad: [
          {
            specialty: 'Cirugía',
            pacientesActuales: 0,
            egresos: 1,
            fallecidos: 0,
            traslados: 0,
            aerocardal: 0,
            fach: 0,
            diasOcupados: 1,
            contribucionRelativa: 100,
            tasaMortalidad: 0,
            promedioDiasEstada: 1,
          },
        ],
      });
      const recoveredReclassification = {
        date: '2026-03-31',
        movementKind: 'discharge' as const,
        movementId: 'd-1',
        specialty: 'Cirugía',
      };

      mockGetDateRangeFromPreset.mockImplementation((preset: string) =>
        preset === 'last7days'
          ? { startDate: '2026-03-25', endDate: '2026-03-31' }
          : { startDate: '2026-03-01', endDate: '2026-03-31' }
      );
      let reads7d = 0;
      mockFetchRecordsRangeSorted.mockImplementation((start: string) => {
        if (start === '2026-03-18') {
          reads7d += 1;
          if (reads7d === 2) {
            return new Promise<DailyRecord[]>(resolve => {
              deferred7dRefresh.resolve = resolve;
            });
          }
        }
        return Promise.resolve([]);
      });
      mockSyncRecordsRange.mockResolvedValue([]);
      mockCalculateMinsalStats.mockReturnValue(null);

      let reclass30dCalls = 0;
      mockFetchReclassifications.mockImplementation((start: string) => {
        if (start === '2026-01-29') {
          reclass30dCalls += 1;
          if (reclass30dCalls <= 2) {
            return Promise.reject(new Error('30d reclassifications failed initially'));
          }
          return Promise.resolve([recoveredReclassification]);
        }
        return Promise.resolve([]);
      });

      let remote30dCalls = 0;
      mockCallable.mockImplementation((payload: { startDate: string }) => {
        if (payload.startDate === '2026-03-01') {
          remote30dCalls += 1;
          return Promise.resolve({ data: remote30dCalls === 1 ? stale30dStats : updated30dStats });
        }
        return Promise.resolve({ data: buildStats({ periodStart: '2026-03-25' }) });
      });

      const wrapper = createQueryClientTestWrapper({
        config: {
          defaultOptions: {
            queries: {
              retry: false,
              retryDelay: 0,
            },
          },
        },
      }).wrapper;

      const { result } = renderHook(() => useMinsalStats('lastMonth'), { wrapper });
      await waitFor(() =>
        expect(result.current.stats?.porEspecialidad[0]?.specialty).toBe('Oftalmología')
      );
      expect(result.current.canExportExcel).toBe(false);

      act(() => {
        result.current.setPreset('last7days');
      });
      await waitFor(() => expect(result.current.stats?.periodStart).toBe('2026-03-25'));

      let pending7dRefresh: Promise<void> | undefined;
      act(() => {
        pending7dRefresh = result.current.refresh();
      });

      act(() => {
        result.current.setPreset('lastMonth');
      });

      await waitFor(() => expect(result.current.canExportExcel).toBe(true));
      expect(result.current.stats?.porEspecialidad[0]?.specialty).toBe('Cirugía');
      expect(remote30dCalls).toBe(2);

      await act(async () => {
        deferred7dRefresh.resolve?.([]);
        await pending7dRefresh;
      });
    });
  });
});
