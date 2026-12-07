import React from 'react';
import type { AuthContextType } from '@/context/AuthContext';
import type { CensusContextType } from '@/context/CensusContext';
import { useCensusContext } from '@/context/CensusContext';
import { useAuth } from '@/context/AuthContext';
import {
  useDailyRecordRecordReader,
  useDailyRecordSyncStateReader,
} from '@/context/DailyRecordContext';
import type { DailyRecordContextType } from '@/context/dailyRecordContextContracts';
import { useExportManager, type UseExportManagerReturn } from '@/hooks/useExportManager';
import { useCensusMasterExcelExport } from '@/hooks/useCensusMasterExcelExport';
import type { UseUIStateReturn } from '@/hooks/useAppState';
import {
  resolveSpecialistCapabilities,
  resolveSpecialistCensusAccessProfile,
  type SpecialistCapabilities,
} from '@/shared/access/specialistAccessPolicy';
import {
  canTriggerCensusExports,
  canVerifyPassiveBackupForRole,
} from '@/shared/access/operationalAccessPolicy';

export interface AppContentRuntime {
  auth: AuthContextType;
  record: DailyRecordContextType['record'];
  dateNav: CensusContextType['dateNav'];
  censusEmail: CensusContextType['censusEmail'];
  fileOps: CensusContextType['fileOps'];
  nurseSignature: CensusContextType['nurseSignature'];
  specialistCapabilities: SpecialistCapabilities;
  censusAccessProfile: ReturnType<typeof resolveSpecialistCensusAccessProfile>;
  canUseCensusExports: boolean;
  canVerifyArchiveStatus: boolean;
  exportManager: UseExportManagerReturn;
  handleExportExcel: () => Promise<void>;
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

interface UseAppContentRuntimeParams {
  ui: UseUIStateReturn;
  /** Defers passive backup archive verification (Storage SDK + probe) until critical startup reads settle. */
  canVerifyArchiveStatusReady?: boolean;
}

const resolveAppContentAccess = (role: AuthContextType['role'], currentModule: string) => {
  const censusAccessProfile = resolveSpecialistCensusAccessProfile(role);
  return {
    specialistCapabilities: resolveSpecialistCapabilities(role),
    censusAccessProfile,
    canUseCensusExports: canTriggerCensusExports({
      role,
      accessProfile: censusAccessProfile,
    }),
    canVerifyArchiveStatus: canVerifyPassiveBackupForRole(role, currentModule),
  };
};

const canVerifyArchiveStatusWithRuntime = (
  role: AuthContextType['role'],
  currentModule: string,
  remoteSyncStatus: AuthContextType['remoteSyncStatus'],
  canVerifyArchiveStatusReady: boolean
): boolean =>
  canVerifyArchiveStatusReady &&
  canVerifyPassiveBackupForRole(role, currentModule) &&
  remoteSyncStatus === 'ready';

const resolveExportManagerParams = (
  dateNav: CensusContextType['dateNav'],
  ui: UseUIStateReturn,
  canVerifyArchiveStatus: boolean
) => ({
  currentDateString: dateNav.currentDateString,
  selectedYear: dateNav.selectedYear,
  selectedMonth: dateNav.selectedMonth,
  selectedDay: dateNav.selectedDay,
  record: null,
  currentModule: ui.currentModule,
  selectedShift: ui.selectedShift,
  canVerifyArchiveStatus,
});

export const useAppContentRuntime = ({
  ui,
  canVerifyArchiveStatusReady = true,
}: UseAppContentRuntimeParams): AppContentRuntime => {
  const { dateNav, censusEmail, fileOps, nurseSignature } = useCensusContext();
  const readRecordFromContext = useDailyRecordRecordReader();
  const readSyncState = useDailyRecordSyncStateReader();
  const auth = useAuth();
  const readSyncStateRef = React.useRef(readSyncState);
  const readRecordRef = React.useRef(readRecordFromContext);
  const selectedDateRef = React.useRef(dateNav.currentDateString);
  React.useEffect(() => {
    selectedDateRef.current = dateNav.currentDateString;
  }, [dateNav.currentDateString]);

  React.useEffect(() => {
    readSyncStateRef.current = readSyncState;
  }, [readSyncState]);

  React.useEffect(() => {
    readRecordRef.current = readRecordFromContext;
  }, [readRecordFromContext]);

  const { specialistCapabilities, censusAccessProfile, canUseCensusExports } = React.useMemo(
    () => resolveAppContentAccess(auth.role, ui.currentModule),
    [auth.role, ui.currentModule]
  );
  const canVerifyArchiveStatus = React.useMemo(
    () =>
      canVerifyArchiveStatusWithRuntime(
        auth.role,
        ui.currentModule,
        auth.remoteSyncStatus,
        canVerifyArchiveStatusReady
      ),
    [auth.remoteSyncStatus, auth.role, canVerifyArchiveStatusReady, ui.currentModule]
  );

  const flushBeforeExport = React.useCallback(async () => {
    const activeElement = document.activeElement;
    if (activeElement instanceof HTMLElement) {
      activeElement.blur();
    }

    const { waitForExportReadiness } =
      await import('@/hooks/controllers/exportReadinessController');
    return waitForExportReadiness({
      expectedDate: dateNav.currentDateString,
      readState: () => {
        const liveSync = readSyncStateRef.current?.() ?? {
          syncStatus: 'idle' as const,
          hasSaveException: undefined,
        };
        return {
          selectedDate: selectedDateRef.current,
          recordDate: readRecordRef.current?.()?.date,
          ...liveSync,
        };
      },
      now: Date.now,
      wait,
    });
  }, [dateNav.currentDateString]);

  const readRecord = React.useCallback(() => readRecordRef.current?.() ?? null, []);

  const exportManager = useExportManager(
    React.useMemo(
      () => ({
        ...resolveExportManagerParams(dateNav, ui, canVerifyArchiveStatus),
        flushBeforeExport,
        getStableRecordForExport: readRecord,
      }),
      [canVerifyArchiveStatus, dateNav, flushBeforeExport, readRecord, ui]
    )
  );

  const handleExportExcel = useCensusMasterExcelExport({
    currentDateString: dateNav.currentDateString,
    selectedYear: dateNav.selectedYear,
    selectedMonth: dateNav.selectedMonth,
    selectedDay: dateNav.selectedDay,
    flushBeforeExport,
    readRecord,
  });

  return React.useMemo(
    () => ({
      auth,
      record: null,
      dateNav,
      censusEmail,
      fileOps,
      nurseSignature,
      specialistCapabilities,
      censusAccessProfile,
      canUseCensusExports,
      canVerifyArchiveStatus,
      exportManager,
      handleExportExcel,
    }),
    [
      auth,
      canUseCensusExports,
      canVerifyArchiveStatus,
      censusAccessProfile,
      censusEmail,
      dateNav,
      exportManager,
      fileOps,
      handleExportExcel,
      nurseSignature,
      specialistCapabilities,
    ]
  );
};
