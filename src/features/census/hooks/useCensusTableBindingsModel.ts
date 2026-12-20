import { useCallback, useMemo, type CSSProperties } from 'react';

import { resolveCensusTableProjection } from '@/features/census/controllers/censusTableColumnProfileController';
import { useClinicalDocumentPresenceByBed } from '@/features/census/hooks/useClinicalDocumentPresenceByBed';
import { useCensusTableModel } from '@/features/census/hooks/useCensusTableModel';
import { useCensusActionCommands } from '@/features/census/context/censusActionContexts';
import { canReadClinicalDocuments } from '@/shared/access/clinicalDocumentAccessPolicy';
import {
  useDailyRecordBeds,
  useDailyRecordMeta,
  useDailyRecordMovements,
} from '@/context/DailyRecordContext';
import { useDailyRecordDayActions } from '@/context/useDailyRecordScopedActions';
import { useConfirmDialog, useNotification } from '@/context/UIContext';
import { useAuth } from '@/context/AuthContext';
import { useTableConfig, type TableColumnConfig } from '@/context/TableConfigContext';
import { usePostRemoteStartupReady } from '@/context/PostRemoteStartupContext';
import type { CensusAccessProfile } from '@/shared/access/censusAccessProfile';
import { useDeferredCensusEnhancement } from '@/features/census/hooks/useDeferredCensusEnhancement';

interface UseCensusTableBindingsModelParams {
  currentDateString: string;
  readOnly?: boolean;
  clinicalEditingDisabled?: boolean;
  accessProfile?: CensusAccessProfile;
}

const NO_EXTRA_BEDS: string[] = [];
const EMPTY_DISCHARGED_RUTS: ReadonlySet<string> = new Set();

/**
 * Builds a set of RUTs that were discharged on this census day.
 * Used to detect same-day readmissions for the new-admission badge.
 */
const buildDischargedRuts = (
  discharges: Array<{ rut?: string }> | undefined
): ReadonlySet<string> => {
  if (!discharges || discharges.length === 0) return EMPTY_DISCHARGED_RUTS;
  const ruts = new Set<string>();
  for (const d of discharges) {
    if (d.rut) ruts.add(d.rut);
  }
  return ruts;
};

const resolveCensusTableStyle = (totalWidth: number): CSSProperties => ({
  width: `${totalWidth}px`,
  minWidth: '100%',
});

export const useCensusTableBindingsModel = ({
  currentDateString,
  readOnly = false,
  clinicalEditingDisabled = false,
  accessProfile = 'default',
}: UseCensusTableBindingsModelParams) => {
  const { role, remoteSyncStatus } = useAuth();
  const postRemoteStartupReady = usePostRemoteStartupReady();
  const beds = useDailyRecordBeds();
  const meta = useDailyRecordMeta();
  const { resetDay } = useDailyRecordDayActions();
  const { handleRowAction } = useCensusActionCommands();
  const { confirm } = useConfirmDialog();
  const { warning } = useNotification();
  const { config, isEditMode, updateColumnWidth } = useTableConfig();
  const { columns } = config;

  const { unifiedRows, bedTypes, canDeleteRecord, resetDayDeniedMessage, handleClearAll } =
    useCensusTableModel({
      currentDateString,
      role,
      beds,
      activeExtraBeds: meta?.activeExtraBeds || NO_EXTRA_BEDS,
      overrides: meta?.bedTypeOverrides,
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

  const canReadClinical = canReadClinicalDocuments(role);
  const canResolveClinicalDocumentPresence = useDeferredCensusEnhancement(
    Boolean(beds) && canReadClinical && remoteSyncStatus === 'ready' && postRemoteStartupReady
  );
  const clinicalDocumentCountsByBedId = useClinicalDocumentPresenceByBed({
    unifiedRows,
    enabled: canResolveClinicalDocumentPresence,
  });

  const movements = useDailyRecordMovements();
  const dischargedRuts = useMemo(
    () => buildDischargedRuts(movements?.discharges),
    [movements?.discharges]
  );

  // Keep projected columns, table style, and header props referentially stable across patient
  // edits so React.memo on CensusTableHeader and EmptyBedRow stays intact.
  const tableProjection = useMemo(
    () => resolveCensusTableProjection(columns, accessProfile),
    [accessProfile, columns]
  );

  const tableStyle = useMemo(
    () => resolveCensusTableStyle(tableProjection.visibleTotalWidth),
    [tableProjection.visibleTotalWidth]
  );

  const headerProps = useMemo(
    () => ({
      readOnly,
      columns: tableProjection.projectedColumns,
      isEditMode,
      canDeleteRecord,
      resetDayDeniedMessage,
      onClearAll: handleClearAll,
      accessProfile,
      onResizeColumn: handleColumnResize,
    }),
    [
      accessProfile,
      canDeleteRecord,
      handleClearAll,
      handleColumnResize,
      isEditMode,
      readOnly,
      resetDayDeniedMessage,
      tableProjection.projectedColumns,
    ]
  );

  const bodyProps = useMemo(
    () => ({
      unifiedRows,
      currentDateString,
      readOnly,
      clinicalEditingDisabled,
      columns: tableProjection.projectedColumns,
      visibleColumnCount: tableProjection.visibleColumnCount,
      bedTypes,
      role,
      accessProfile,
      clinicalDocumentCountsByBedId,
      dischargedRuts,
      onAction: handleRowAction,
    }),
    [
      accessProfile,
      bedTypes,
      clinicalDocumentCountsByBedId,
      clinicalEditingDisabled,
      currentDateString,
      dischargedRuts,
      handleRowAction,
      readOnly,
      role,
      tableProjection.projectedColumns,
      tableProjection.visibleColumnCount,
      unifiedRows,
    ]
  );

  const bindings = useMemo(() => {
    if (!beds) {
      return null;
    }

    return {
      headerProps,
      bodyProps,
      tableStyle,
    };
  }, [beds, bodyProps, headerProps, tableStyle]);

  return {
    isReady: Boolean(beds) && Boolean(bindings),
    recordDate: meta?.date,
    bindings,
  };
};
