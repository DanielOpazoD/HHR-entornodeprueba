import type { PatientData } from '@/types/domain/patient';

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
import { NursingScalesVisibleContext } from '@/features/census/hooks/useNursingScalesVisible';
import { CensusTableViewport } from './CensusTableViewport';
import { CensusTableHeader } from '@/features/census/components/CensusTableHeader';
import { CensusTableBody } from '@/features/census/components/CensusTableBody';
import {
  ClinicalDerivedDayProvider,
  useCensusClinicalDerivedDay,
} from '@/features/census/components/patient-row/clinicalDerivedDayContext';
import { useCensusTableBindingsModel } from '@/features/census/hooks/useCensusTableBindingsModel';
import { useDailyRecordBeds, useDailyRecordData } from '@/context/DailyRecordContext';
import { useDailyRecordBedActions } from '@/context/useDailyRecordScopedActions';
import { ViewLoader } from '@/components/ui/ViewLoader';
import type { CensusAccessProfile } from '@/shared/access/censusAccessProfile';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { resolveEmptyBedSaveAction } from '@/features/census/controllers/admitPatientGate';
import { useAdmitPatient } from '@/hooks/useAdmitPatient';
import { useNotification } from '@/context/UIContext';
import { createScopedLogger } from '@/services/utils/loggerScope';

import { useDailyRecordFreshnessUi } from '@/features/census/hooks/useDailyRecordFreshnessUi';
import { Eye } from 'lucide-react';
import {
  filterCensusRowsByAttention,
  getCensusAttentionFilterLabel,
  type CensusAttentionFilter,
} from '@/features/census/controllers/rowAcuityController';
import type { EloisaManualPatientPayload } from '@/features/rayen-manual-import';
import { useCensusBedDeepLinkFocus } from '@/features/census/hooks/useCensusBedDeepLinkFocus';
import type { UnifiedBedRow } from '@/features/census/types/censusTableTypes';
const censusTableAdmitLogger = createScopedLogger('CensusTableAdmit');
const EMPTY_BED_OPTIONS: Array<{ id: string; label: string }> = [];
const EMPTY_UNIFIED_ROWS: UnifiedBedRow[] = [];
const LazyDemographicsModal = lazyWithRetry(() =>
  import('@/features/census/components/demographics/DemographicsModal').then(module => ({
    default: module.DemographicsModal,
  }))
);
const LazyEloisaPatientCodeImportModal = lazyWithRetry(() =>
  import('@/features/rayen-manual-import').then(module => ({
    default: module.EloisaPatientCodeImportModal,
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
  const { record } = useDailyRecordData();
  const clinicalDerivedDay = useCensusClinicalDerivedDay(record, currentDateString);
  return (
    <ClinicalDerivedDayProvider value={clinicalDerivedDay}>{children}</ClinicalDerivedDayProvider>
  );
};

/** Keeps the latest committed lastUpdated timestamp in a ref without re-rendering CensusTable. */
const CensusTableLastUpdatedSync: React.FC<{
  targetRef: React.MutableRefObject<string | undefined>;
}> = ({ targetRef }) => {
  const { record } = useDailyRecordData();
  useLayoutEffect(() => {
    targetRef.current = record?.lastUpdated;
  }, [record?.lastUpdated, targetRef]);
  return null;
};

interface CensusEmptyBedAdmissionModalsProps {
  currentDateString: string;
  activeEmptyBedId: string | null;
  isEloisaCodeImportOpen: boolean;
  onCloseEmptyBedDemographics: () => void;
  onOpenEloisaCodeImport: () => void;
  onCloseEloisaCodeImport: () => void;
}

/**
 * Mounted only while an empty-bed admission modal is open so normal census editing does not
 * subscribe CensusTable to full-record updates or admission mutation hooks.
 */
const CensusEmptyBedAdmissionModals: React.FC<CensusEmptyBedAdmissionModalsProps> = ({
  currentDateString,
  activeEmptyBedId,
  isEloisaCodeImportOpen,
  onCloseEmptyBedDemographics,
  onOpenEloisaCodeImport,
  onCloseEloisaCodeImport,
}) => {
  const { updatePatientMultiple } = useDailyRecordBedActions();
  const { record } = useDailyRecordData();
  const beds = useDailyRecordBeds();
  const admitPatient = useAdmitPatient();
  const { error: notifyError, success: notifySuccess } = useNotification();

  const emptyBedData = useMemo(
    () => (activeEmptyBedId ? createEmptyPatient(activeEmptyBedId) : null),
    [activeEmptyBedId]
  );

  const emptyBedOptions = useMemo(() => {
    if (!isEloisaCodeImportOpen) return EMPTY_BED_OPTIONS;
    return Object.entries(beds ?? {})
      .filter(([, patient]) => !patient?.patientName?.trim() && !patient?.isBlocked)
      .map(([bedId, patient]) => ({ id: bedId, label: patient?.bedName || bedId }));
  }, [beds, isEloisaCodeImportOpen]);

  const importEloisaPatient = useCallback(
    async (payload: EloisaManualPatientPayload, targetBedId: string): Promise<string | null> => {
      const target = record?.beds?.[targetBedId];
      if (!target || target.patientName?.trim() || target.isBlocked) {
        return 'La cama seleccionada ya no está disponible. Actualiza la selección.';
      }
      const [{ findManualPatientDuplicate }, { buildEloisaAdmissionInput }] = await Promise.all([
        import('@/features/rayen-manual-import'),
        import('@/features/census/components/eloisaAdmissionInput'),
      ]);
      const duplicate = findManualPatientDuplicate(record, payload);
      if (duplicate) {
        return duplicate.kind === 'rut'
          ? `Este RUT ya está presente en la cama ${duplicate.bedId}. No se creó otro ingreso.`
          : `Este episodio de Eloísa ya está presente en la cama ${duplicate.bedId}.`;
      }
      const outcome = await admitPatient({
        ...buildEloisaAdmissionInput(payload, targetBedId, {
          now: new Date(),
          createId: () => globalThis.crypto.randomUUID(),
        }),
        recordDate: currentDateString,
        baseRecord: record,
      });
      if (outcome.status.status === 'ready' || outcome.status.status === 'degraded') {
        onCloseEloisaCodeImport();
        notifySuccess('Paciente incorporado', `Se agregó a la cama ${targetBedId}.`);
        return null;
      }
      return (
        outcome.applicationOutcome.userSafeMessage ||
        outcome.applicationOutcome.issues[0]?.message ||
        'No se pudo guardar el paciente. No se realizó una escritura parcial.'
      );
    },
    [admitPatient, currentDateString, notifySuccess, onCloseEloisaCodeImport, record]
  );

  const saveEmptyBedDemographics = useCallback(
    async (updatedFields: Partial<PatientData>) => {
      if (!activeEmptyBedId) {
        return;
      }

      const action = resolveEmptyBedSaveAction(updatedFields);

      switch (action.kind) {
        case 'noop':
          onCloseEmptyBedDemographics();
          return;
        case 'admit-command': {
          const outcome = await admitPatient({
            bedId: activeEmptyBedId,
            patientName: action.input.patientName,
            rut: action.input.rut,
            admissionDate: action.input.admissionDate,
            pathology: action.input.pathology,
            recordDate: currentDateString,
            baseRecord: record,
          });
          if (outcome.status.status === 'ready' || outcome.status.status === 'degraded') {
            onCloseEmptyBedDemographics();
            return;
          }
          // Command rejected the input (blocked / failed). Surface the
          // typed userSafeMessage to the clinician; do NOT fall back to
          // the legacy dispatch, otherwise we would silently bypass the
          // command's guard (e.g., anonymous actor) the user is trying
          // to enforce.
          censusTableAdmitLogger.warn('admitPatientCommand rejected', {
            bedId: activeEmptyBedId,
            outcomeStatus: outcome.status.status,
            issues: outcome.applicationOutcome.issues,
          });
          notifyError(
            'No se pudo registrar la admisión',
            outcome.applicationOutcome.userSafeMessage ||
              outcome.applicationOutcome.issues[0]?.message ||
              'Revisa los datos e intenta nuevamente.'
          );
          return;
        }
        case 'legacy-dispatch':
          updatePatientMultiple(activeEmptyBedId, action.input);
          onCloseEmptyBedDemographics();
          return;
      }
    },
    [
      activeEmptyBedId,
      admitPatient,
      currentDateString,
      notifyError,
      onCloseEmptyBedDemographics,
      record,
      updatePatientMultiple,
    ]
  );

  return (
    <>
      {activeEmptyBedId && emptyBedData ? (
        <Suspense fallback={null}>
          <LazyDemographicsModal
            isOpen
            onClose={onCloseEmptyBedDemographics}
            onCancel={onCloseEmptyBedDemographics}
            onEmptySave={onCloseEmptyBedDemographics}
            data={emptyBedData}
            onSave={saveEmptyBedDemographics}
            bedId={activeEmptyBedId}
            recordDate={currentDateString}
            requiresCompleteDemographics
            onImportEloisaCode={onOpenEloisaCodeImport}
          />
        </Suspense>
      ) : null}

      {isEloisaCodeImportOpen ? (
        <Suspense fallback={null}>
          <LazyEloisaPatientCodeImportModal
            isOpen
            emptyBeds={emptyBedOptions}
            onClose={onCloseEloisaCodeImport}
            onConfirm={importEloisaPatient}
          />
        </Suspense>
      ) : null}
    </>
  );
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
  const nursingScalesVisible = useTableConfig().config.nursingScalesVisible !== false;
  const [isEloisaCodeImportOpen, setIsEloisaCodeImportOpen] = useState(false);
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

  const openEloisaCodeImport = useCallback(() => {
    setActiveEmptyBedId(null);
    setIsEloisaCodeImportOpen(true);
  }, []);

  const closeEloisaCodeImport = useCallback(() => {
    setIsEloisaCodeImportOpen(false);
  }, []);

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
      className="overflow-visible rounded-xl print:bg-white print:shadow-none"
      data-testid="census-table-shell"
    >
      <CensusTableLastUpdatedSync targetRef={recordLastUpdatedRef} />
      <div className="relative overflow-visible">
        {activeAttentionLabel ? (
          <div
            className="flex min-h-8 items-center justify-between gap-3 rounded-t-xl border-b border-slate-200 bg-slate-50/90 px-3 py-1 text-xs text-slate-700"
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
            className="text-left border-collapse print:text-xs relative text-[12px] leading-tight table-fixed"
            style={tableStyle}
          >
            <NursingScalesVisibleContext.Provider value={nursingScalesVisible}>
              <CensusTableHeader {...headerProps} scoresAction={scoresAction} />
              <CensusClinicalDerivedDayBoundary currentDateString={currentDateString}>
                <CensusTableBody
                  {...bodyProps}
                  getRecordLastUpdated={getRecordLastUpdated}
                  unifiedRows={filteredUnifiedRows}
                  onActivateEmptyBed={openEmptyBedDemographics}
                />
              </CensusClinicalDerivedDayBoundary>
            </NursingScalesVisibleContext.Provider>
          </table>
        </CensusTableViewport>
      </div>

      {activeEmptyBedId !== null || isEloisaCodeImportOpen ? (
        <CensusEmptyBedAdmissionModals
          currentDateString={currentDateString}
          activeEmptyBedId={activeEmptyBedId}
          isEloisaCodeImportOpen={isEloisaCodeImportOpen}
          onCloseEmptyBedDemographics={closeEmptyBedDemographics}
          onOpenEloisaCodeImport={openEloisaCodeImport}
          onCloseEloisaCodeImport={closeEloisaCodeImport}
        />
      ) : null}
    </div>
  );
};

export const CensusTable = React.memo(CensusTableComponent);
