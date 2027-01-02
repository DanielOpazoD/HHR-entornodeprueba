import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useIdleReady } from '@/hooks/useDeferredStartupReady';
import {
  ensureDbReady,
  hospitalDB,
  isDatabaseInFallbackMode,
} from '@/services/storage/indexeddb/indexedDbCore';
import { countStaffUsage, type StaffUsage } from '@/services/staff/staffUsage';
import type { EloisaStaffIdentity } from '@/services/staff/eloisaStaffIdentity';
import { collectRecordedStaffNames } from '@/services/staff/dailyRecordStaffing';
import { getActiveHospitalId } from '@/constants/firestorePaths';

const STAFF_USAGE_IDLE_TIMEOUT_MS = 2_000;

/**
 * Cache only staffing fields for both roles; clinical edits must not rescan 90 censuses.
 * The counts only order the nurse and TENS pickers, so one read per session is enough:
 * the key sits outside `['staff']`, which the staleness guard invalidates on every tab
 * return, and focus or reconnect do not re-read it.
 *
 * Yielded to browser idle so reading up to 90 daily records from IndexedDB never
 * contends with today's census hydration on the same `dailyRecords` store.
 */
export const useStaffUsage = (identities: EloisaStaffIdentity[]): StaffUsage => {
  const idleReady = useIdleReady(true, STAFF_USAGE_IDLE_TIMEOUT_MS);
  const { data } = useQuery({
    queryKey: ['staffUsage', getActiveHospitalId()],
    enabled: idleReady,
    staleTime: 30 * 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
    queryFn: async () => {
      await ensureDbReady();
      if (isDatabaseInFallbackMode()) return [];
      const snapshots: Array<{ nurses: string[]; tensDayShift: string[] }> = [];
      // Stream via Dexie cursor instead of materializing up to 90 full DailyRecords simultaneously.
      await hospitalDB.dailyRecords
        .orderBy('date')
        .reverse()
        .limit(90)
        .each(record => {
          const { nurseNames, tensNames } = collectRecordedStaffNames(record);
          snapshots.push({ nurses: nurseNames, tensDayShift: tensNames });
        });
      return snapshots;
    },
  });
  return useMemo(() => countStaffUsage(data ?? [], identities), [data, identities]);
};
