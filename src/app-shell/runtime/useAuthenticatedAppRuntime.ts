import React from 'react';
import { useAppState } from '@/hooks/useAppState';
import { useDeferredCensusEmail } from '@/app-shell/runtime/useDeferredCensusEmail';
import { useClinicalToday } from '@/hooks/useClinicalToday';
import { useStaleDayEditGuard } from '@/hooks/useStaleDayEditGuard';
import { useDailyRecord } from '@/hooks/useDailyRecord';
import { useExistingDaysQuery } from '@/hooks/useExistingDaysQuery';
import { useFileOperations } from '@/hooks/useFileOperations';
import { resolveCensusDateSelection } from '@/components/layout/app-content/appContentCensusDateController';
import { resolveShiftNurseSignature } from '@/services/staff/dailyRecordStaffing';
import type { AuthContextType } from '@/context/AuthContext';
import type { CensusContextType } from '@/context/CensusContext';
import type { UseDateNavigationReturn } from '@/hooks/useDateNavigation';
import { markPerf } from '@/shared/runtime/perfAudit';
import { startDailyActionTiming } from '@/services/observability/dailyActionTiming';

interface UseAuthenticatedAppRuntimeParams {
  auth: AuthContextType;
  dateNav: UseDateNavigationReturn;
}

export const useAuthenticatedAppRuntime = ({ auth, dateNav }: UseAuthenticatedAppRuntimeParams) => {
  const ui = useAppState({ date: dateNav.currentDateString });
  // Daily-action timing lives as long as this session's app; leaving it drops the open window.
  React.useEffect(() => startDailyActionTiming(), []);
  const clinicalToday = useClinicalToday();
  const { setSelectedYear, setSelectedMonth, setSelectedDay } = dateNav;
  const goToClinicalToday = React.useCallback(() => {
    const selection = resolveCensusDateSelection(clinicalToday);
    if (!selection) return;
    setSelectedYear(selection.year);
    setSelectedMonth(selection.month);
    setSelectedDay(selection.day);
  }, [clinicalToday, setSelectedYear, setSelectedMonth, setSelectedDay]);
  const shouldRunCensusRuntimeExtras = ui.currentModule === 'CENSUS';
  // Built here (inside the UI + audit providers) and injected down so the bed
  // dispatcher can confirm/audit edits to a previous day without coupling the
  // lower-level record hooks to those providers.
  const ensureStaleDayEditAllowed = useStaleDayEditGuard(clinicalToday, goToClinicalToday);
  const dailyRecordHook = useDailyRecord(
    dateNav.currentDateString,
    auth.remoteSyncStatus,
    ensureStaleDayEditAllowed
  );
  const { record } = dailyRecordHook;

  const { data } = useExistingDaysQuery(dateNav.selectedYear, dateNav.selectedMonth, {
    enabled: shouldRunCensusRuntimeExtras,
  });
  React.useEffect(() => {
    if (shouldRunCensusRuntimeExtras && data) {
      markPerf('existing-days:ready', `${dateNav.selectedYear}-${dateNav.selectedMonth + 1}`);
    }
  }, [data, dateNav.selectedMonth, dateNav.selectedYear, shouldRunCensusRuntimeExtras]);

  const existingDaysInMonth = React.useMemo(() => data ?? [], [data]);

  const nurseSignature = React.useMemo(() => resolveShiftNurseSignature(record, 'night'), [record]);

  const { censusEmail, censusEmailBridge } = useDeferredCensusEmail({
    record,
    currentDateString: dateNav.currentDateString,
    nurseSignature,
    selectedYear: dateNav.selectedYear,
    selectedMonth: dateNav.selectedMonth,
    selectedDay: dateNav.selectedDay,
    user: auth.currentUser,
    role: auth.role,
    enabled: shouldRunCensusRuntimeExtras,
  });

  const fileOps = useFileOperations(record, dailyRecordHook.refresh);

  // Memoize CensusContext independently of dailyRecordHook so bed edits only notify
  // DailyRecordContext slice subscribers, not shell/fileOps/dateNav consumers.
  const censusContextValue = React.useMemo<CensusContextType>(
    () => ({
      dateNav: { ...dateNav, existingDaysInMonth, clinicalToday, goToClinicalToday },
      fileOps,
      censusEmail,
      nurseSignature,
    }),
    [
      censusEmail,
      clinicalToday,
      dateNav,
      existingDaysInMonth,
      fileOps,
      goToClinicalToday,
      nurseSignature,
    ]
  );

  return { dailyRecordHook, ui, censusContextValue, censusEmailBridge };
};
