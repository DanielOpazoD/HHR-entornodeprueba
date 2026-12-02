/**
 * useExistingDaysQuery Hook
 * Replaces the legacy useExistingDays hook with TanStack Query.
 * Resolves race conditions when changing months and provides a centralized cache.
 */

import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/config/queryClient';
import {
  doStoredDaysHavePatientData,
  fetchExistingDaysInMonth,
} from '@/services/records/recordQueryService';
import {
  DAILY_RECORD_STORE_CHANGED_EVENT,
  type DailyRecordStoreChangedEventDetail,
  isDailyRecordStoreChangeRelevantToMonth,
} from '@/services/storage/indexeddb/indexedDbRecordEvents';

interface UseExistingDaysQueryOptions {
  enabled?: boolean;
}

const EXISTING_DAYS_IDLE_TIMEOUT_MS = 300;

type BrowserWindowWithIdleCallback = Window & {
  requestIdleCallback?: (callback: IdleRequestCallback, options?: IdleRequestOptions) => number;
  cancelIdleCallback?: (handle: number) => void;
};

const supportsIdleCallback = (): boolean =>
  typeof window !== 'undefined' &&
  typeof (window as BrowserWindowWithIdleCallback).requestIdleCallback === 'function';

/**
 * Hook to calculate which days in the selected month have patient data.
 * @param selectedYear - The year selected in navigation
 * @param selectedMonth - The month selected in navigation (0-indexed)
 */
export const useExistingDaysQuery = (
  selectedYear: number,
  selectedMonth: number,
  options: UseExistingDaysQueryOptions = {}
) => {
  const queryClient = useQueryClient();
  const enabled = options.enabled ?? true;
  // Yield the initial full-month IndexedDB scan until the browser finishes painting today's
  // census; once unlocked, month switches and live store updates run immediately.
  const [idleReady, setIdleReady] = useState<boolean>(() => !supportsIdleCallback());

  useEffect(() => {
    if (!enabled || idleReady) {
      return;
    }

    const browserWindow = window as BrowserWindowWithIdleCallback;
    const scheduleIdle = browserWindow.requestIdleCallback;
    if (!scheduleIdle) {
      const timeoutId = window.setTimeout(() => setIdleReady(true), 0);
      return () => window.clearTimeout(timeoutId);
    }

    const handle = scheduleIdle(
      () => {
        setIdleReady(true);
      },
      { timeout: EXISTING_DAYS_IDLE_TIMEOUT_MS }
    );
    return () => {
      browserWindow.cancelIdleCallback?.(handle);
    };
  }, [enabled, idleReady]);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
      return;
    }

    const queryKey = queryKeys.existingDays.byMonth(selectedYear, selectedMonth);
    const monthPrefix = `${selectedYear}-${String(selectedMonth + 1).padStart(2, '0')}-`;
    const rescanMonth = () => void queryClient.invalidateQueries({ queryKey });
    const handleStoreChanged = (event: Event) => {
      const detail = (event as CustomEvent<DailyRecordStoreChangedEventDetail>).detail;
      if (!isDailyRecordStoreChangeRelevantToMonth(detail, selectedYear, selectedMonth + 1)) {
        return;
      }

      // Saving a day that is already marked can only keep or drop its marker, so only
      // that day is re-read. New days, deletes and clears still rescan the month, and so
      // does any event while a rescan is running: its older read would overwrite the
      // single-day answer.
      const marked = queryClient.getQueryData<number[]>(queryKey);
      const savedDates =
        detail?.operation === 'save'
          ? (detail.dates ?? []).filter(date => date.startsWith(monthPrefix))
          : [];
      const onlyMarkedDays =
        marked !== undefined &&
        savedDates.length > 0 &&
        queryClient.isFetching({ queryKey }) === 0 &&
        savedDates.every(date => {
          const dayPart = date.split('-')[2];
          return dayPart !== undefined && marked.includes(parseInt(dayPart));
        });
      if (!onlyMarkedDays) {
        rescanMonth();
        return;
      }

      void doStoredDaysHavePatientData(savedDates).then(stillMarked => {
        if (!stillMarked) rescanMonth();
      }, rescanMonth);
    };

    window.addEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, handleStoreChanged);
    return () => window.removeEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, handleStoreChanged);
  }, [enabled, queryClient, selectedYear, selectedMonth]);

  return useQuery({
    queryKey: queryKeys.existingDays.byMonth(selectedYear, selectedMonth),
    queryFn: async () => {
      // selectedMonth is 0-indexed in JS (0=Jan), but our records use 1-indexed strings (01=Jan)
      try {
        return await fetchExistingDaysInMonth(selectedYear, selectedMonth + 1);
      } catch (error) {
        const knownDays = queryClient.getQueryData<number[]>(
          queryKeys.existingDays.byMonth(selectedYear, selectedMonth)
        );
        // Deliberate: keep known calendar markers; visible error UI awaits a product decision.
        if (knownDays !== undefined) return knownDays;
        throw error;
      }
    },
    enabled: enabled && idleReady,
    staleTime: 1000 * 60 * 5,
  });
};
