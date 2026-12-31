import { usePrintGuard } from '@/hooks/usePrintGuard';
import { useLayoutEffect, useMemo, useRef } from 'react';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { useNotification } from '@/context/UIContext';
import type { ExportReadiness } from '@/hooks/controllers/exportReadinessController';

const loadExportManagerActions = () => import('@/hooks/controllers/exportManagerActions');

interface UseExportManagerProps {
  currentDateString: string;
  record: DailyRecord | null;
  currentModule: string;
  selectedShift: 'day' | 'night';
  flushBeforeExport?: () => Promise<ExportReadiness>;
  getStableRecordForExport?: () => DailyRecord | null;
}

export interface UseExportManagerReturn {
  handleExportPDF: () => Promise<void>;
  prepareBeforeEmail: () => Promise<boolean>;
}

export const useExportManager = ({
  currentDateString,
  record,
  currentModule,
  selectedShift,
  flushBeforeExport,
  getStableRecordForExport,
}: UseExportManagerProps): UseExportManagerReturn => {
  const { success, error: notifyError, warning } = useNotification();
  const currentRecordRef = useRef({ date: currentDateString, record });
  useLayoutEffect(() => {
    currentRecordRef.current = { date: currentDateString, record };
    return () => {
      currentRecordRef.current = { date: '', record: null };
    };
  }, [currentDateString, record]);

  const beginPrint = usePrintGuard([currentDateString, currentModule, selectedShift].join('/'));
  return useMemo(() => {
    const prepareContext = {
      expectedDate: currentDateString,
      flushBeforeExport,
      readRecord: getStableRecordForExport ?? (() => currentRecordRef.current.record),
      readDate: () => currentRecordRef.current.date,
      warning,
    };
    const notifications = { success, warning, error: notifyError };
    return {
      async handleExportPDF() {
        const isCurrent = beginPrint();
        const manager = await loadExportManagerActions();
        if (isCurrent()) {
          await manager.runExportHandoffPdfAction({
            isCurrent,
            prepareContext,
            notifications,
            selectedShift,
            currentModule,
          });
        }
      },
      async prepareBeforeEmail() {
        const isCurrent = beginPrint();
        const manager = await loadExportManagerActions();
        return isCurrent()
          ? manager.runPrepareCensusEmailAction({
              isCurrent,
              prepareContext,
            })
          : false;
      },
    };
  }, [
    currentDateString,
    flushBeforeExport,
    getStableRecordForExport,
    warning,
    success,
    notifyError,
    beginPrint,
    selectedShift,
    currentModule,
  ]);
};
