import { sessionEpochGuard } from '@/services/session/sessionStorageTransition';
import { usePrintGuard } from '@/hooks/usePrintGuard';
import { useCallback } from 'react';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { useNotification } from '@/context/UIContext';
import type { ExportReadiness } from '@/hooks/controllers/exportReadinessController';

interface UseCensusMasterExcelExportParams {
  currentDateString: string;
  selectedYear: number;
  selectedMonth: number;
  selectedDay: number;
  flushBeforeExport: () => Promise<ExportReadiness>;
  readRecord: () => DailyRecord | null;
}

export const useCensusMasterExcelExport = ({
  currentDateString,
  selectedYear,
  selectedMonth,
  selectedDay,
  flushBeforeExport,
  readRecord,
}: UseCensusMasterExcelExportParams): (() => Promise<void>) => {
  const { error: notifyError, info: notifyInfo, warning } = useNotification();

  const begin = usePrintGuard(currentDateString);
  return useCallback(async () => {
    const sameSession = sessionEpochGuard();
    const isCurrent = begin();
    const { runCensusMasterExcelExportAction } =
      await import('@/hooks/controllers/censusMasterExcelExportAction');
    if (!sameSession()) return;
    await runCensusMasterExcelExportAction({
      isCurrent,
      currentDateString,
      selectedYear,
      selectedMonth,
      selectedDay,
      flushBeforeExport,
      readRecord,
      notifyInfo,
      notifyError,
      warning,
    });
  }, [
    begin,
    currentDateString,
    flushBeforeExport,
    notifyError,
    notifyInfo,
    readRecord,
    selectedDay,
    selectedMonth,
    selectedYear,
    warning,
  ]);
};
