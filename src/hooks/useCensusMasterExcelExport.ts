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

  return useCallback(async () => {
    const { runCensusMasterExcelExportAction } =
      await import('@/hooks/controllers/censusMasterExcelExportAction');
    await runCensusMasterExcelExportAction({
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
