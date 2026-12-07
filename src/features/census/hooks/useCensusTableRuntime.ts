import { useCallback } from 'react';
import { useDailyRecordBeds, useDailyRecordMeta } from '@/context/DailyRecordContext';
import { useDailyRecordDayActions } from '@/context/useDailyRecordScopedActions';
import { useCensusActionCommands } from '@/features/census/context/censusActionContexts';
import { useConfirmDialog, useNotification } from '@/context/UIContext';
import { useAuth } from '@/context/AuthContext';
import { useTableConfig, type TableColumnConfig } from '@/context/TableConfigContext';
import { useCensusTableModel } from './useCensusTableModel';

const NO_EXTRA_BEDS: string[] = [];

interface UseCensusTableRuntimeParams {
  currentDateString: string;
}

export const useCensusTableRuntime = ({ currentDateString }: UseCensusTableRuntimeParams) => {
  const beds = useDailyRecordBeds();
  const meta = useDailyRecordMeta();
  const overrides = meta?.bedTypeOverrides;
  const { resetDay } = useDailyRecordDayActions();
  const { handleRowAction } = useCensusActionCommands();
  const { confirm } = useConfirmDialog();
  const { warning } = useNotification();
  const { role } = useAuth();
  const { config, isLoading: tableConfigLoading, isEditMode, updateColumnWidth } = useTableConfig();
  const { columns } = config;

  const tableModel = useCensusTableModel({
    currentDateString,
    role,
    beds,
    activeExtraBeds: meta?.activeExtraBeds || NO_EXTRA_BEDS,
    overrides,
    resetDay,
    confirm,
    warning,
  });

  const handleColumnResize = useCallback(
    (column: keyof TableColumnConfig) => (width: number) => {
      updateColumnWidth(column, width);
    },
    [updateColumnWidth]
  );

  return {
    beds,
    meta,
    overrides,
    resetDay,
    handleRowAction,
    confirm,
    warning,
    role,
    config,
    isEditMode,
    updateColumnWidth,
    columns,
    tableConfigLoading,
    handleColumnResize,
    ...tableModel,
  };
};
