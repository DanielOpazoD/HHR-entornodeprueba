import type { DailyRecord } from '@/types/domain/dailyRecord';
import {
  prepareRecordExport,
  type ExportReadiness,
} from '@/hooks/controllers/exportReadinessController';
import { createScopedLogger } from '@/services/utils/loggerScope';

const censusMasterExportFlowLogger = createScopedLogger('CensusMasterExportFlow');

const loadCensusMasterExcelExporter = async () =>
  import('@/services/exporters/censusMasterExport').then(
    module => module.generateCensusMasterExcel
  );

export interface RunCensusMasterExcelExportParams {
  currentDateString: string;
  selectedYear: number;
  selectedMonth: number;
  selectedDay: number;
  flushBeforeExport: () => Promise<ExportReadiness>;
  readRecord: () => DailyRecord | null;
  notifyInfo: (title: string, message?: string) => void;
  notifyError: (title: string, message?: string) => void;
  warning: (title: string, message?: string) => void;
}

export const runCensusMasterExcelExportAction = async ({
  currentDateString,
  selectedYear,
  selectedMonth,
  selectedDay,
  flushBeforeExport,
  readRecord,
  notifyInfo,
  notifyError,
  warning,
}: RunCensusMasterExcelExportParams): Promise<void> => {
  const prepared = await prepareRecordExport({
    expectedDate: currentDateString,
    flushBeforeExport,
    readRecord,
    warning,
    allowEmptyRecord: true,
  });
  if (!prepared) return;
  const generateCensusMasterExcel = await loadCensusMasterExcelExporter();
  const result = await generateCensusMasterExcel(selectedYear, selectedMonth, selectedDay);
  if (result.outcome === 'no_data') {
    notifyInfo('Sin datos para exportar', result.userSafeMessage);
    return;
  }
  if (result.outcome === 'failed') {
    censusMasterExportFlowLogger.error(`Census master export failed: ${result.reason}`);
    notifyError('No se pudo exportar el censo', result.userSafeMessage);
  }
};
