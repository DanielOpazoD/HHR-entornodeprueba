import { usePrintGuard } from '@/hooks/usePrintGuard';
import { useState, useCallback, useLayoutEffect, useMemo, useRef } from 'react';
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
  handlePrintWithBrowserOptions: () => Promise<void>;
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
  const buildPrepareContext = useCallback(
    () => ({
      currentDateString,
      flushBeforeExport,
      readRecord: () =>
        getStableRecordForExport ? getStableRecordForExport() : currentRecordRef.current.record,
      readDate: () => currentRecordRef.current.date,
      warning,
    }),
    [currentDateString, flushBeforeExport, getStableRecordForExport, warning]
  );

  const handleExportPDF = useCallback(async () => {
    const isCurrent = beginPrint();
    const { runExportHandoffPdfAction } = await loadExportManagerActions();
    if (!isCurrent()) return;
    await runExportHandoffPdfAction({
      isCurrent,
      prepareContext: buildPrepareContext(),
      selectedShift,
      currentModule,
      notifications: { success, warning, error: notifyError },
    });
  }, [
    beginPrint,
    buildPrepareContext,
    currentModule,
    notifyError,
    selectedShift,
    success,
    warning,
  ]);

  const handlePrintWithBrowserOptions = useCallback(async () => {
    const { runPrintWithBrowserOptionsAction } = await loadExportManagerActions();
    await runPrintWithBrowserOptionsAction(buildPrepareContext());
  }, [buildPrepareContext]);

  const handleBackupExcel = useCallback(async () => {
    setIsBackingUp(true);
    try {
      const { runBackupCensusExcelAction } = await loadExportManagerActions();
      await runBackupCensusExcelAction({
        prepareContext: buildPrepareContext(),
        selectedYear,
        selectedMonth,
        selectedDay,
        currentDateString,
        setIsArchived,
        notifications: { success, warning, error: notifyError },
      });
    } finally {
      setIsBackingUp(false);
    }
  }, [
    buildPrepareContext,
    currentDateString,
    notifyError,
    selectedDay,
    selectedMonth,
    selectedYear,
    setIsArchived,
    success,
    warning,
  ]);

  const handleBackupHandoff = useCallback(
    async (mode?: 'print-and-backup') => {
      const isCurrent = beginPrint();
      const { runBackupHandoffPdfAction } = await loadExportManagerActions();
      if (!isCurrent()) return;
      await runBackupHandoffPdfAction({
        isCurrent,
        prepareContext: buildPrepareContext(),
        selectedShift,
        isArchived,
        print: mode === 'print-and-backup',
        confirm,
        setIsBackingUp,
        setIsArchived,
        notifications: { success, warning, error: notifyError },
      });
    },
    [
      beginPrint,
      buildPrepareContext,
      confirm,
      isArchived,
      notifyError,
      selectedShift,
      setIsArchived,
      success,
      warning,
    ]
  );

  return useMemo(
    () => ({
      isArchived,
      isBackingUp,
      handleExportPDF,
      handlePrintWithBrowserOptions,
      handleBackupExcel,
      handleBackupHandoff,
    }),
    [
      handleBackupExcel,
      handleBackupHandoff,
      handleExportPDF,
      handlePrintWithBrowserOptions,
      isArchived,
      isBackingUp,
    ]
  );
};
