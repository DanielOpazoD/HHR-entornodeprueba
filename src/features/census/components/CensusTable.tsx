import { observeCensusTable } from '@/features/census/hooks/observeCensusTable';
import React, {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { useTableConfig } from '@/context/TableConfigContext';
import {
  NursingScalesVisibleContext,
  VitalColorsVisibleContext,
} from '@/features/census/hooks/useCensusViewPreferences';
import { hasCustomCensusWidths } from '../controllers/censusTableColumnProfileController';
import { CensusTableViewport } from './CensusTableViewport';
import { CensusTableHeader } from '@/features/census/components/CensusTableHeader';
import { CensusTableBody } from '@/features/census/components/CensusTableBody';
import {
  ClinicalDerivedDayProvider,
  useCensusClinicalDerivedDay,
} from '@/features/census/components/patient-row/clinicalDerivedDayContext';
import { useCensusTableBindingsModel } from '@/features/census/hooks/useCensusTableBindingsModel';
import { useDailyRecordRecord } from '@/context/DailyRecordContext';
import { useOptionalDailyRecordBedActions } from '@/context/useDailyRecordScopedActions';
import { useNotification } from '@/context/UIContext';
import { ViewLoader } from '@/components/ui/ViewLoader';
import {
  isSpecialistCensusAccessProfile,
  type CensusAccessProfile,
} from '@/shared/access/censusAccessProfile';

import { useDailyRecordFreshnessUi } from '@/features/census/hooks/useDailyRecordFreshnessUi';
import { Eye } from 'lucide-react';
import {
  filterCensusRowsByAttention,
  getCensusAttentionFilterLabel,
  type CensusAttentionFilter,
} from '@/features/census/controllers/rowAcuityController';
import { useCensusBedDeepLinkFocus } from '@/features/census/hooks/useCensusBedDeepLinkFocus';
import type { UnifiedBedRow } from '@/features/census/types/censusTableTypes';

const EMPTY_UNIFIED_ROWS: UnifiedBedRow[] = [];
const LazyCensusEmptyBedAdmissionModals = lazyWithRetry(() =>
  import('./CensusEmptyBedAdmissionModals').then(module => ({
    default: module.CensusEmptyBedAdmissionModals,
  }))
);

/**
 * Isolates full-record reads for the clinicalDerived day marker so syncStatus/staff/movement ticks
 * never re-render CensusTable or CensusTableBody when the marker is unchanged.
 */
const CensusClinicalDerivedDayBoundary: React.FC<{
  currentDateString: string;
  children: React.ReactNode;
}> = ({ currentDateString, children }) => {
  const record = useDailyRecordRecord();
  const clinicalDerivedDay = useCensusClinicalDerivedDay(record, currentDateString);
  return (
    <ClinicalDerivedDayProvider value={clinicalDerivedDay}>{children}</ClinicalDerivedDayProvider>
  );
};

/** Keeps the latest committed lastUpdated timestamp in a ref without re-rendering CensusTable. */
const CensusTableLastUpdatedSync: React.FC<{
  targetRef: React.MutableRefObject<string | undefined>;
}> = ({ targetRef }) => {
  const record = useDailyRecordRecord();
  useLayoutEffect(() => {
    targetRef.current = record?.lastUpdated;
  }, [record?.lastUpdated, targetRef]);
  return null;
};

interface CensusTableProps {
  currentDateString: string;
  readOnly?: boolean;
  accessProfile?: CensusAccessProfile;
  attentionFilter?: CensusAttentionFilter;
  onClearAttentionFilter?: () => void;
  scoresAction?: React.ReactNode;
}

const CensusTableComponent: React.FC<CensusTableProps> = ({
  currentDateString,
  readOnly = false,
  accessProfile = 'default',
  attentionFilter = 'all',
  onClearAttentionFilter,
  scoresAction,
}) => {
  const [activeEmptyBedId, setActiveEmptyBedId] = useState<string | null>(null);
  const { config: tableConfig } = useTableConfig();
  const nursingScalesVisible = tableConfig.nursingScalesVisible !== false;
  const vitalColorsVisible = tableConfig.vitalColorsVisible !== false;
  const tableRootRef = useRef<HTMLDivElement>(null);
  const recordLastUpdatedRef = useRef<string | undefined>(undefined);
  const getRecordLastUpdated = useCallback(() => recordLastUpdatedRef.current, []);
  const freshnessUi = useDailyRecordFreshnessUi(currentDateString);
  const clinicalEditingDisabled = freshnessUi.isClinicalEditingBlocked;
  const { isReady, recordDate, bindings } = useCensusTableBindingsModel({
    currentDateString,
    readOnly,
    clinicalEditingDisabled,
    accessProfile,
  });

  const canObserveTable = isReady && Boolean(bindings) && recordDate === currentDateString;
  useEffect(() => {
    if (!canObserveTable) return undefined;
    return observeCensusTable(currentDateString, tableRootRef.current);
  }, [currentDateString, canObserveTable]);
  const { info: notifyInfo } = useNotification();
  const reportMissingBed = useCallback(
    (bedId: string) => {
      notifyInfo('Cama no visible', `La cama ${bedId} no tiene una fila visible en este censo.`);
    },
    [notifyInfo]
  );
  useCensusBedDeepLinkFocus(tableRootRef, currentDateString, canObserveTable, reportMissingBed);

  useEffect(() => {
    if (!canObserveTable) return undefined;
    const handleBedRowShortcut = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      ) {
        return;
      }
      const direction = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
      if (!direction) return;
      const target = event.target as HTMLElement | null;
      if (target?.tagName === 'SELECT') return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      const container = tableRootRef.current;
      if (!container || container.closest('[hidden]')) return;
      const rows = Array.from(
        container.querySelectorAll<HTMLTableRowElement>('tbody tr[data-bed-id]')
      );
      if (rows.length === 0) return;
      const currentRow = target?.closest<HTMLTableRowElement>('tbody tr[data-bed-id]') ?? null;
      const currentIndex = currentRow ? rows.indexOf(currentRow) : -1;
      const nextRow =
        currentIndex === -1
          ? direction > 0
            ? rows[0]
            : rows[rows.length - 1]
          : rows[currentIndex + direction];
      if (!nextRow) return;
      event.preventDefault();
      nextRow.tabIndex = -1;
      nextRow.focus({ preventScroll: true });
      nextRow.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    };

    document.addEventListener('keydown', handleBedRowShortcut);
    return () => document.removeEventListener('keydown', handleBedRowShortcut);
  }, [canObserveTable]);

  useEffect(() => {
    const hasHardContextReset = Object.values(freshnessUi.clinicalFieldLocksByBedId).some(
      locks => locks.allClinical
    );
    const activeElement = document.activeElement;
    if (
      hasHardContextReset &&
      activeElement instanceof HTMLElement &&
      tableRootRef.current?.contains(activeElement)
    ) {
      activeElement.blur();
    }
  }, [freshnessUi.clinicalFieldLocksByBedId]);

  const closeEmptyBedDemographics = useCallback(() => {
    setActiveEmptyBedId(null);
  }, []);

  const openEmptyBedDemographics = useCallback(
    (bedId: string) => {
      if (clinicalEditingDisabled) {
        return;
      }
      setActiveEmptyBedId(bedId);
    },
    [clinicalEditingDisabled]
  );

  const bedActions = useOptionalDailyRecordBedActions();
  const canBlockEmptyBeds =
    !readOnly &&
    !clinicalEditingDisabled &&
    !isSpecialistCensusAccessProfile(accessProfile) &&
    Boolean(bedActions?.toggleBlockBed);
  const handleBlockEmptyBed = useCallback(
    (bedId: string, reason: string) => {
      if (!canBlockEmptyBeds) return;
      bedActions?.toggleBlockBed(bedId, reason);
    },
    [bedActions, canBlockEmptyBeds]
  );

  const unifiedRows = bindings?.bodyProps.unifiedRows;
  const filteredUnifiedRows = useMemo(
    () =>
      unifiedRows
        ? filterCensusRowsByAttention(unifiedRows, currentDateString, attentionFilter)
        : EMPTY_UNIFIED_ROWS,
    [attentionFilter, currentDateString, unifiedRows]
  );

  if (!isReady || !bindings) return <ViewLoader />;

  const { headerProps, bodyProps, tableStyle } = bindings;
  const activeAttentionLabel =
    attentionFilter === 'all' ? null : getCensusAttentionFilterLabel(attentionFilter);

  return (
    <div
      ref={tableRootRef}
      className="overflow-visible rounded-lg print:bg-white print:shadow-none"
      data-testid="census-table-shell"
    >
      <CensusTableLastUpdatedSync targetRef={recordLastUpdatedRef} />
      <div className="relative overflow-visible">
        {activeAttentionLabel ? (
          <div
            className="flex min-h-8 items-center justify-between gap-3 rounded-t-lg border-b border-slate-200 bg-slate-50/90 px-3 py-1 text-xs text-slate-700"
            data-testid="census-vigilance-mode-banner"
            role="status"
          >
            <span className="inline-flex items-center gap-1.5 font-semibold">
              <Eye size={14} className="text-amber-600" aria-hidden="true" />
              {activeAttentionLabel}
              <span className="font-normal text-slate-500">
                · {filteredUnifiedRows.length}{' '}
                {filteredUnifiedRows.length === 1 ? 'paciente visible' : 'pacientes visibles'}
              </span>
            </span>
            {onClearAttentionFilter ? (
              <button
                type="button"
                onClick={onClearAttentionFilter}
                className="rounded-md px-2 py-1 font-semibold text-teal-700 transition-colors hover:bg-teal-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
              >
                Ver censo completo
              </button>
            ) : null}
          </div>
        ) : null}
        <CensusTableViewport accessProfile={bodyProps.accessProfile}>
          <table
            data-testid="census-table"
            data-fit-columns={
              !headerProps.isEditMode && !hasCustomCensusWidths(headerProps.columns)
            }
            className="text-left border-collapse print:text-xs relative text-[12px] leading-tight table-fixed"
            style={tableStyle}
          >
            <NursingScalesVisibleContext.Provider value={nursingScalesVisible}>
              <VitalColorsVisibleContext.Provider value={vitalColorsVisible}>
                <CensusTableHeader {...headerProps} scoresAction={scoresAction} />
                <CensusClinicalDerivedDayBoundary currentDateString={currentDateString}>
                  <CensusTableBody
                    {...bodyProps}
                    getRecordLastUpdated={getRecordLastUpdated}
                    unifiedRows={filteredUnifiedRows}
                    onActivateEmptyBed={openEmptyBedDemographics}
                    onBlockEmptyBed={canBlockEmptyBeds ? handleBlockEmptyBed : undefined}
                  />
                </CensusClinicalDerivedDayBoundary>
              </VitalColorsVisibleContext.Provider>
            </NursingScalesVisibleContext.Provider>
          </table>
        </CensusTableViewport>
      </div>

      {activeEmptyBedId !== null ? (
        <Suspense fallback={null}>
          <LazyCensusEmptyBedAdmissionModals
            currentDateString={currentDateString}
            activeEmptyBedId={activeEmptyBedId}
            onCloseEmptyBedDemographics={closeEmptyBedDemographics}
          />
        </Suspense>
      ) : null}
    </div>
  );
};

export const CensusTable = React.memo(CensusTableComponent);
