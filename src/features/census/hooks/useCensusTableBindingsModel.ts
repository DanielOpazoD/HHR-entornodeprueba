import { useMemo, type CSSProperties } from 'react';

import {
  resolveVisibleCensusColumnCount,
  resolveVisibleCensusColumns,
  resolveVisibleCensusTotalWidth,
} from '@/features/census/controllers/censusTableColumnProfileController';
import type { TableColumnConfig } from '@/context/TableConfigContext';
import { useClinicalDocumentPresenceByBed } from '@/features/census/hooks/useClinicalDocumentPresenceByBed';
import { useCensusTableRuntime } from '@/features/census/hooks/useCensusTableRuntime';
import { canReadClinicalDocuments } from '@/shared/access/clinicalDocumentAccessPolicy';
import { useDailyRecordMovements } from '@/context/DailyRecordContext';
import { useAuth } from '@/context/AuthContext';
import { usePostRemoteStartupReady } from '@/context/PostRemoteStartupContext';
import type { CensusAccessProfile } from '@/shared/access/censusAccessProfile';
import { useDeferredCensusEnhancement } from '@/features/census/hooks/useDeferredCensusEnhancement';

interface UseCensusTableBindingsModelParams {
  currentDateString: string;
  readOnly?: boolean;
  clinicalEditingDisabled?: boolean;
  accessProfile?: CensusAccessProfile;
}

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

const resolveCensusTableProjection = (
  columns: TableColumnConfig,
  accessProfile?: CensusAccessProfile
) => ({
  projectedColumns: resolveVisibleCensusColumns(columns, accessProfile),
  visibleColumnCount: resolveVisibleCensusColumnCount(columns, accessProfile),
  visibleTotalWidth: resolveVisibleCensusTotalWidth(columns, accessProfile),
});

export const useCensusTableBindingsModel = ({
  currentDateString,
  readOnly = false,
  clinicalEditingDisabled = false,
  accessProfile = 'default',
}: UseCensusTableBindingsModelParams) => {
  const { remoteSyncStatus } = useAuth();
  const postRemoteStartupReady = usePostRemoteStartupReady();
  const tableViewModel = useCensusTableRuntime({ currentDateString });
  const canReadClinical = canReadClinicalDocuments(tableViewModel.role);
  const canResolveClinicalDocumentPresence = useDeferredCensusEnhancement(
    Boolean(tableViewModel.beds) &&
      canReadClinical &&
      remoteSyncStatus === 'ready' &&
      postRemoteStartupReady
  );
  const clinicalDocumentCountsByBedId = useClinicalDocumentPresenceByBed({
    unifiedRows: tableViewModel.unifiedRows,
    currentDateString,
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
    () => resolveCensusTableProjection(tableViewModel.columns, accessProfile),
    [accessProfile, tableViewModel.columns]
  );

  const tableStyle = useMemo(
    () => resolveCensusTableStyle(tableProjection.visibleTotalWidth),
    [tableProjection.visibleTotalWidth]
  );

  const headerProps = useMemo(
    () => ({
      readOnly,
      columns: tableProjection.projectedColumns,
      isEditMode: tableViewModel.isEditMode,
      canDeleteRecord: tableViewModel.canDeleteRecord,
      resetDayDeniedMessage: tableViewModel.resetDayDeniedMessage,
      onClearAll: tableViewModel.handleClearAll,
      accessProfile,
      onResizeColumn: tableViewModel.handleColumnResize,
    }),
    [
      accessProfile,
      readOnly,
      tableProjection.projectedColumns,
      tableViewModel.canDeleteRecord,
      tableViewModel.handleClearAll,
      tableViewModel.handleColumnResize,
      tableViewModel.isEditMode,
      tableViewModel.resetDayDeniedMessage,
    ]
  );

  const bodyProps = useMemo(
    () => ({
      unifiedRows: tableViewModel.unifiedRows,
      currentDateString,
      readOnly,
      clinicalEditingDisabled,
      columns: tableProjection.projectedColumns,
      visibleColumnCount: tableProjection.visibleColumnCount,
      bedTypes: tableViewModel.bedTypes,
      role: tableViewModel.role,
      accessProfile,
      clinicalDocumentCountsByBedId,
      dischargedRuts,
      onAction: tableViewModel.handleRowAction,
    }),
    [
      accessProfile,
      clinicalDocumentCountsByBedId,
      clinicalEditingDisabled,
      currentDateString,
      dischargedRuts,
      readOnly,
      tableProjection.projectedColumns,
      tableProjection.visibleColumnCount,
      tableViewModel.bedTypes,
      tableViewModel.handleRowAction,
      tableViewModel.role,
      tableViewModel.unifiedRows,
    ]
  );

  const bindings = useMemo(() => {
    if (!tableViewModel.beds) {
      return null;
    }

    return {
      headerProps,
      bodyProps,
      tableStyle,
    };
  }, [bodyProps, headerProps, tableStyle, tableViewModel.beds]);

  return {
    isReady: Boolean(tableViewModel.beds) && Boolean(bindings),
    recordDate: tableViewModel.meta?.date,
    bindings,
  };
};
