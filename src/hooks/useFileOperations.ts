import React, { useState, useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { useNotification } from '@/context/UIContext';

const loadFileOperationsActions = () => import('@/hooks/controllers/fileOperationsActions');

export interface UseFileOperationsReturn {
  handleExportJSON: () => void;
  handleExportCSV: () => void;
  handleImportJSON: (e: React.ChangeEvent<HTMLInputElement>) => Promise<void>;
  handleImportFile: (file: File) => Promise<void>;
  error: string | null;
  clearError: () => void;
}

/**
 * Hook to manage file import/export operations
 * Extracts file handling logic from App.tsx for cleaner separation of concerns
 */
export const useFileOperations = (
  record: DailyRecord | null,
  onRefresh: () => void
): UseFileOperationsReturn => {
  const [error, setError] = useState<string | null>(null);
  const clearError = useCallback(() => setError(null), []);

  const { success, error: notifyError, warning } = useNotification();
  const dispatchNotification = useCallback(
    (notification: {
      channel: 'success' | 'warning' | 'error';
      title: string;
      message?: string;
    }) => {
      if (notification.channel === 'success') {
        success(notification.title, notification.message);
      } else if (notification.channel === 'warning') {
        warning(notification.title, notification.message);
      } else {
        notifyError(notification.title, notification.message);
      }
    },
    [notifyError, success, warning]
  );

  const handleExportJSON = useCallback(() => {
    void loadFileOperationsActions().then(({ runExportJsonAction }) =>
      runExportJsonAction(dispatchNotification)
    );
  }, [dispatchNotification]);

  const recordRef = useRef(record);
  useLayoutEffect(() => {
    recordRef.current = record;
  }, [record]);

  const handleExportCSV = useCallback(() => {
    void loadFileOperationsActions().then(({ runExportCsvAction }) =>
      runExportCsvAction(recordRef.current, dispatchNotification)
    );
  }, [dispatchNotification]);

  const handleImportFile = useCallback(
    async (file: File) => {
      const { runImportFileAction } = await loadFileOperationsActions();
      await runImportFileAction({
        file,
        dispatchNotification,
        setError,
        onRefresh,
      });
    },
    [dispatchNotification, onRefresh]
  );

  const handleImportJSON = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      if (e.target.files && e.target.files[0]) {
        await handleImportFile(e.target.files[0]);
        // Reset input
        e.target.value = '';
      }
    },
    [handleImportFile]
  );

  return useMemo(
    () => ({
      handleExportJSON,
      handleExportCSV,
      handleImportJSON,
      handleImportFile,
      error,
      clearError,
    }),
    [handleExportJSON, handleExportCSV, handleImportJSON, handleImportFile, error, clearError]
  );
};
