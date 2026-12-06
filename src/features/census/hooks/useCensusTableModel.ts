import type { PatientData } from '@/types/domain/patient';

import { useCallback, useMemo } from 'react';
import { BEDS } from '@/constants/beds';
import { TableColumnConfig } from '@/context/TableConfigContext';
import { getTodayISO } from '@/utils/dateCoreUtils';
import type { ControllerConfirmDescriptor } from '@/shared/contracts/controllers/confirmDescriptor';
import {
  buildCensusBedRows,
  buildVisibleBedsFromSignature,
  resolveVisibleBedTypes,
  resolveVisibleExtraBedsSignature,
} from '@/features/census/controllers/censusTableViewController';
import {
  executeResetDayController,
  resolveResetDayPermission,
} from '@/features/census/controllers/censusResetDayController';
import type { BedTypesById, UnifiedBedRow } from '@/features/census/types/censusTableTypes';

interface UseCensusTableModelParams {
  currentDateString: string;
  role: string | undefined;
  beds: Record<string, PatientData> | null | undefined;
  activeExtraBeds: string[];
  overrides: Record<string, string> | null | undefined;
  columns: TableColumnConfig;
  resetDay: () => void;
  confirm: (descriptor: ControllerConfirmDescriptor) => Promise<boolean>;
  warning: (title: string, message: string) => void;
}

interface UseCensusTableModelResult {
  canDeleteRecord: boolean;
  resetDayDeniedMessage: string;
  unifiedRows: UnifiedBedRow[];
  bedTypes: BedTypesById;
  totalWidth: number;
  handleClearAll: () => Promise<void>;
}

export const useCensusTableModel = ({
  currentDateString,
  role,
  beds,
  activeExtraBeds,
  overrides,
  columns,
  resetDay,
  confirm,
  warning,
}: UseCensusTableModelParams): UseCensusTableModelResult => {
  const isToday = currentDateString === getTodayISO();

  const resetDayPermission = useMemo(() => {
    return resolveResetDayPermission({
      role,
      isToday,
    });
  }, [isToday, role]);

  const visibleExtraBedsSignature = resolveVisibleExtraBedsSignature({
    allBeds: BEDS,
    beds,
    activeExtraBeds,
  });

  const visibleBeds = useMemo(
    () => buildVisibleBedsFromSignature(BEDS, visibleExtraBedsSignature),
    [visibleExtraBedsSignature]
  );

  const { unifiedRows } = useMemo(() => {
    return buildCensusBedRows({
      visibleBeds,
      beds,
    });
  }, [beds, visibleBeds]);

  const bedTypes = useMemo(() => {
    return resolveVisibleBedTypes({
      visibleBeds,
      overrides,
    });
  }, [overrides, visibleBeds]);

  const totalWidth = useMemo(() => {
    return Object.values(columns).reduce((sum, width) => sum + width, 0);
  }, [columns]);

  const handleClearAll = useCallback(async () => {
    const result = await executeResetDayController(resetDayPermission, {
      warning,
      confirm,
      resetDay,
    });

    if (!result.ok) {
      warning('No se pudo reiniciar', result.error.message);
    }
  }, [confirm, resetDay, resetDayPermission, warning]);

  return {
    canDeleteRecord: resetDayPermission.canDeleteRecord,
    resetDayDeniedMessage: resetDayPermission.denialMessage,
    unifiedRows,
    bedTypes,
    totalWidth,
    handleClearAll,
  };
};
