import { useLatestRef } from '@/hooks/useLatestRef';
import React from 'react';
import type { AuthContextType } from '@/context/AuthContext';
import type { CensusContextType } from '@/context/CensusContext';
import { useCensusContext } from '@/context/CensusContext';
import { useAuth } from '@/context/AuthContext';
import {
  useDailyRecordRecordReader,
  useDailyRecordSyncStateReader,
} from '@/context/DailyRecordContext';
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

export interface AppContentRuntime extends CensusContextType {
  auth: AuthContextType;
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

export const useAppContentRuntime = ({
  ui,
  canVerifyArchiveStatusReady = true,
}: UseAppContentRuntimeParams): AppContentRuntime => {
  const { dateNav, censusEmail, fileOps, nurseSignature } = useCensusContext();
  const readRecordFromContext = useDailyRecordRecordReader();
  const readSyncState = useDailyRecordSyncStateReader();
  const auth = useAuth();
  // The action keeps the date clicked. After blur and each wait, consult the latest commit.
  const { currentDateString, selectedYear, selectedMonth, selectedDay } = dateNav;
  const latest = useLatestRef({ currentDateString, readRecordFromContext, readSyncState });
  const censusAccessProfile = React.useMemo(
    () => resolveSpecialistCensusAccessProfile(auth.role),
    [auth.role]
  );
  const specialistCapabilities = React.useMemo(
    () => resolveSpecialistCapabilities(auth.role),
    [auth.role]
  );
  const canUseCensusExports = canTriggerCensusExports({
    role: auth.role,
    accessProfile: censusAccessProfile,
  });
  const canVerifyArchiveStatus =
    canVerifyArchiveStatusReady &&
    auth.remoteSyncStatus === 'ready' &&
    canVerifyPassiveBackupForRole(auth.role, ui.currentModule);
  const flushBeforeExport = React.useCallback(async () => {
    const activeElement = document.activeElement;
    if (activeElement instanceof HTMLElement) {
      activeElement.blur();
    }

    const { waitForExportReadiness } =
      await import('@/hooks/controllers/exportReadinessController');
    return waitForExportReadiness({
      expectedDate: currentDateString,
      readState: () => {
        const live = latest.current;
        return {
          selectedDate: live.currentDateString,
          recordDate: live.readRecordFromContext?.()?.date,
          ...(live.readSyncState?.() ?? {
            syncStatus: 'idle' as const,
            hasSaveException: undefined,
          }),
        };
      },
      now: Date.now,
      wait,
    });
  }, [currentDateString, latest]);
  const readRecord = React.useCallback(
    () => latest.current.readRecordFromContext?.() ?? null,
    [latest]
  );
  const exportDate = {
    currentDateString,
    selectedYear,
    selectedMonth,
    selectedDay,
    flushBeforeExport,
  };
  const exportManager = useExportManager({
    ...exportDate,
    record: null,
    currentModule: ui.currentModule,
    selectedShift: ui.selectedShift,
    canVerifyArchiveStatus,
    getStableRecordForExport: readRecord,
  });
  const handleExportExcel = useCensusMasterExcelExport({ ...exportDate, readRecord });

  return React.useMemo(
    () => ({
      auth,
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
