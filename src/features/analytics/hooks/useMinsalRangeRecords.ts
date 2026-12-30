import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/config/queryClient';
import { filterRecordsByDateRange } from '@/features/analytics/services/minsalStatsCalculator';
import { resolveSafeMinsalDateRange } from '@/features/analytics/controllers/minsalStatsVerificationController';
import { loadMinsalRangeRecords } from '@/features/analytics/controllers/minsalStatsQueryController';
import { resolvePreviousMinsalPeriod } from '@/features/analytics/services/minsal/minsalStatsInsights';
import type { DateRangeConfig, DateRangePreset } from '@/features/analytics/types/minsalTypes';
import type { DailyRecordMovementState as DailyRecord } from '@/types/domain/dailyRecordSlices';
import {
  MOVEMENT_DATE_CORRECTION_WINDOW_DAYS,
  shiftIsoCalendarDate,
} from '@/domain/movements/movementExportDatePolicy';
import {
  DAILY_RECORD_STORE_CHANGED_EVENT,
  type DailyRecordStoreChangedEventDetail,
  isDailyRecordStoreChangeRelevantToRange,
} from '@/services/storage/indexeddb/indexedDbRecordEvents';
import { getTodayISO } from '@/utils/dateCoreUtils';

export interface UseMinsalRangeRecordsResult {
  dateRange: DateRangeConfig;
  startDate: string;
  endDate: string;
  previousPeriodStart: string;
  previousPeriodEnd: string;
  fetchStart: string;
  fetchEnd: string;
  paddedStart: string;
  paddedEnd: string;
  localRecordsQueryKey: ReturnType<typeof queryKeys.analytics.recordsRange>;
  rangeRecords: DailyRecord[];
  currentRangeRecords: DailyRecord[];
  previousRangeRecords: DailyRecord[];
  isLoading: boolean;
  isFetching: boolean;
  isError: boolean;
  isSuccess: boolean;
  error: Error | null;
  setPreset: (preset: DateRangePreset) => void;
  setCustomRange: (startDate: string, endDate: string) => void;
  setCurrentYearMonth: (month: number) => void;
  requestServerRefresh: () => void;
}

export const useMinsalRangeRecords = (
  initialPreset: DateRangePreset
): UseMinsalRangeRecordsResult => {
  const queryClient = useQueryClient();
  const lastRemoteRangeSyncRef = useRef(new Map<string, number | 'manual'>());
  const [dateRange, setDateRange] = useState<DateRangeConfig>({ preset: initialPreset });

  const { startDate, endDate } = useMemo(() => resolveSafeMinsalDateRange(dateRange), [dateRange]);
  const { previousPeriodStart, previousPeriodEnd } = useMemo(
    () => resolvePreviousMinsalPeriod(startDate, endDate),
    [startDate, endDate]
  );
  const paddedStart = useMemo(
    () => shiftIsoCalendarDate(startDate, -MOVEMENT_DATE_CORRECTION_WINDOW_DAYS),
    [startDate]
  );
  const paddedEnd = useMemo(
    () => shiftIsoCalendarDate(endDate, MOVEMENT_DATE_CORRECTION_WINDOW_DAYS),
    [endDate]
  );
  const fetchStart = previousPeriodStart < paddedStart ? previousPeriodStart : paddedStart;
  const fetchEnd = paddedEnd;

  const localRecordsQueryKey = useMemo(
    () => queryKeys.analytics.recordsRange(fetchStart, fetchEnd),
    [fetchStart, fetchEnd]
  );

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handleStoreChanged = (event: Event) => {
      const detail = (event as CustomEvent<DailyRecordStoreChangedEventDetail>).detail;
      if (!isDailyRecordStoreChangeRelevantToRange(detail, fetchStart, fetchEnd)) {
        return;
      }

      // Never cancel a fetch that is still storing its own synced records. A hidden tab
      // only marks the range stale: it rescans the local days once, when it is shown again.
      void queryClient.invalidateQueries(
        {
          queryKey: localRecordsQueryKey,
          exact: true,
          refetchType: document.visibilityState === 'hidden' ? 'none' : 'active',
        },
        { cancelRefetch: false }
      );
    };

    window.addEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, handleStoreChanged);
    return () => window.removeEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, handleStoreChanged);
  }, [queryClient, localRecordsQueryKey, fetchStart, fetchEnd]);

  const recordsQuery = useQuery({
    queryKey: localRecordsQueryKey,
    queryFn: () =>
      loadMinsalRangeRecords({
        previousPeriodStart: fetchStart,
        endDate: fetchEnd,
        lastRemoteRangeSyncByKey: lastRemoteRangeSyncRef.current,
      }),
    staleTime: 2 * 60 * 1000,
    gcTime: 15 * 60 * 1000,
    retry: 1,
    // Every local change in the range already invalidates this query, so a tab return only
    // rescans when something changed or the data is older than its stale time.
    refetchOnWindowFocus: true,
  });

  const rangeRecords = useMemo(() => recordsQuery.data ?? [], [recordsQuery.data]);
  const currentRangeRecords = useMemo(
    () => filterRecordsByDateRange(rangeRecords, startDate, endDate),
    [rangeRecords, startDate, endDate]
  );
  const previousRangeRecords = useMemo(
    () => filterRecordsByDateRange(rangeRecords, previousPeriodStart, previousPeriodEnd),
    [rangeRecords, previousPeriodEnd, previousPeriodStart]
  );

  const setPreset = useCallback((preset: DateRangePreset) => {
    if (preset === 'currentMonth') {
      setDateRange({
        preset,
        currentYearMonth: Number(getTodayISO().slice(5, 7)),
      });
      return;
    }
    setDateRange({ preset });
  }, []);

  const setCustomRange = useCallback((start: string, end: string) => {
    setDateRange({ preset: 'custom', startDate: start, endDate: end });
  }, []);

  const setCurrentYearMonth = useCallback((month: number) => {
    setDateRange({ preset: 'currentMonth', currentYearMonth: month });
  }, []);

  const requestServerRefresh = useCallback(() => {
    lastRemoteRangeSyncRef.current.set(`${fetchStart}:${fetchEnd}`, 'manual');
  }, [fetchStart, fetchEnd]);

  return {
    dateRange,
    startDate,
    endDate,
    previousPeriodStart,
    previousPeriodEnd,
    fetchStart,
    fetchEnd,
    paddedStart,
    paddedEnd,
    localRecordsQueryKey,
    rangeRecords,
    currentRangeRecords,
    previousRangeRecords,
    isLoading: recordsQuery.isLoading,
    isFetching: recordsQuery.isFetching,
    isError: recordsQuery.isError,
    isSuccess: recordsQuery.isSuccess,
    error: recordsQuery.error,
    setPreset,
    setCustomRange,
    setCurrentYearMonth,
    requestServerRefresh,
  };
};
