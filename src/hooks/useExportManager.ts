import { usePrintGuard } from '@/hooks/usePrintGuard';
import { useState, useLayoutEffect, useMemo, useRef } from 'react';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { useConfirmDialog, useNotification } from '@/context/UIContext';
import { useBackupArchiveStatus } from '@/hooks/useBackupArchiveStatus';
import type { ExportReadiness } from '@/hooks/controllers/exportReadinessController';

const loadExportManagerActions = () => import('@/hooks/controllers/exportManagerActions');

interface UseExportManagerProps {
  currentDateString: string;
  selectedYear: number;
  selectedMonth: number;
  selectedDay: number;
  record: DailyRecord | null;
  currentModule: string;
  selectedShift: 'day' | 'night';
  canVerifyArchiveStatus?: boolean;
  flushBeforeExport?: () => Promise<ExportReadiness>;
  getStableRecordForExport?: () => DailyRecord | null;
}

export interface UseExportManagerReturn {
  isArchived: boolean;
  isBackingUp: boolean;
  handleExportPDF: () => Promise<void>;
  handleBackupExcel: () => Promise<void>;
  handleBackupHandoff: (mode?: 'print-and-backup') => Promise<void>;
}

export const useExportManager = ({
  currentDateString,
  selectedYear,
  selectedMonth,
  selectedDay,
  record,
  currentModule,
  selectedShift,
  canVerifyArchiveStatus = false,
  flushBeforeExport,
  getStableRecordForExport,
}: UseExportManagerProps): UseExportManagerReturn => {
  const { success, error: notifyError, warning } = useNotification();
  const { confirm } = useConfirmDialog();
  const currentRecordRef = useRef({ date: currentDateString, record });
  useLayoutEffect(() => {
    currentRecordRef.current = { date: currentDateString, record };
    return () => {
      currentRecordRef.current = { date: '', record: null };
    };
  }, [currentDateString, record]);

  const [isBackingUp, setIsBackingUp] = useState(false);
  const { isArchived, setIsArchived } = useBackupArchiveStatus({
    currentDateString,
    currentModule,
    selectedShift,
    canVerifyArchiveStatus,
    warning,
    error: notifyError,
  });

  const beginPrint = usePrintGuard([currentDateString, currentModule, selectedShift].join('/'));
  const actions = useMemo(() => {
    const prepareContext = {
      expectedDate: currentDateString,
      flushBeforeExport,
      readRecord: getStableRecordForExport ?? (() => currentRecordRef.current.record),
      readDate: () => currentRecordRef.current.date,
      warning,
    };
    const notifications = { success, warning, error: notifyError };
    async function start() {
      const isCurrent = beginPrint();
      const manager = await loadExportManagerActions();
      return { manager, context: { isCurrent, prepareContext, notifications } };
    }
    return {
      async handleExportPDF() {
        const action = await start();
        if (action.context.isCurrent())
          await action.manager.runExportHandoffPdfAction({
            ...action.context,
            selectedShift,
            currentModule,
          });
      },
      async handleBackupExcel() {
        setIsBackingUp(true);
        try {
          const action = await start();
          if (action.context.isCurrent())
            await action.manager.runBackupCensusExcelAction({
              ...action.context,
              selectedYear,
              selectedMonth,
              selectedDay,
              setIsArchived,
            });
        } finally {
          setIsBackingUp(false);
        }
      },
      async handleBackupHandoff(mode?: 'print-and-backup') {
        const action = await start();
        if (action.context.isCurrent())
          await action.manager.runBackupHandoffPdfAction({
            ...action.context,
            selectedShift,
            isArchived,
            print: mode === 'print-and-backup',
            confirm,
            setIsBackingUp,
            setIsArchived,
          });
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
    selectedYear,
    selectedMonth,
    selectedDay,
    setIsArchived,
    isArchived,
    confirm,
  ]);
  return useMemo(
    () => ({ isArchived, isBackingUp, ...actions }),
    [actions, isArchived, isBackingUp]
  );
};
