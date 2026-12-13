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
  isCurrent: () => boolean;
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
}: RunCensusMasterExcelExportParams): Promise<void> => {
  const prepared = await prepareRecordExport({
    expectedDate: currentDateString,
    flushBeforeExport,
    readRecord,
    warning,
    allowEmptyRecord: true,
  });
  if (!prepared || !isCurrent()) return;
  const stillValid = () => isCurrent() && prepared.canPrint();
  const generateCensusMasterExcel = await loadCensusMasterExcelExporter();
  const result = await generateCensusMasterExcel(
    selectedYear,
    selectedMonth,
    selectedDay,
    stillValid
  );
  if (!stillValid()) return;
  if (result.outcome === 'success' && result.warning)
    warning('Excel descargado con observaciones', result.warning);
  if (result.outcome === 'no_data') {
    notifyInfo('Sin datos para exportar', result.userSafeMessage);
    return;
  }
  if (result.outcome === 'failed') {
    censusMasterExportFlowLogger.error(`Census master export failed: ${result.reason}`);
    notifyError('No se pudo exportar el censo', result.userSafeMessage);
  }
};
