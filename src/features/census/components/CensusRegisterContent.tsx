import { useOnlineStartupReady } from '@/hooks/useDeferredStartupReady';
import React, { Suspense, type CSSProperties, useCallback, useMemo, useState } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import type { BedDefinition } from '@/types/domain/beds';
import type { Statistics } from '@/features/census/types/statistics';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { CensusActionsProvider } from './CensusActionsContext';
import { CensusMovementActionsProvider } from '../context/CensusMovementActionsContext';
import { CensusPrintHeader } from './CensusPrintHeader';
import { CensusAttentionBar } from './CensusAttentionBar';
import { CensusStaffHeader } from './CensusStaffHeader';
import { CensusTableHiddenContext } from '@/features/census/hooks/useClinicalDocumentPresenceByBed';
import { CensusRegisterMainContent } from './CensusRegisterMainContent';
import { CensusOperationalStateBanner } from './CensusOperationalStateBanner';
import type { CensusAccessProfile } from '@/shared/access/censusAccessProfile';
import { isSpecialistCensusAccessProfile } from '@/shared/access/censusAccessProfile';
import { useDeferredCensusEnhancement } from '@/features/census/hooks/useDeferredCensusEnhancement';
import {
  useDailyRecordRecord,
  useDailyRecordStatus,
  useOptionalDailyRecordBeds,
} from '@/context/DailyRecordContext';
import {
  ClinicalDerivedDayProvider,
  useCensusClinicalDerivedDay,
} from './patient-row/clinicalDerivedDayContext';
import { useIsDailyRecordSyncCommit } from '@/features/census/hooks/useDailyRecordWriteStatus';
import { useSyncQueueAlertCounts } from '@/hooks/useSyncQueueAlertCounts';
import { resolveCensusOperationalState } from '@/features/census/controllers/censusOperationalStateController';
import type { CensusAttentionFilter } from '@/features/census/controllers/rowAcuityController';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import '../styles/censusLayout.css';
import type { RenderCensusMedicalHandoffAction } from '@/features/census/contracts/censusMedicalHandoffAction';
import { listClinicalExplorerPatients } from '@/features/census/controllers/clinicalExplorerController';
import { buildCensusBedRows } from '@/features/census/controllers/censusTableViewController';
import { buildCensusLaboratoryCohort } from '../controllers/censusLaboratoryController';
import { ClinicalExplorerBar } from './clinical-explorer/ClinicalExplorerBar';
import {
  LazyClinicalExplorerView,
  openClinicalExplorer,
  useClinicalExplorerSelection,
  useLoadedClinicalExplorerView,
} from './clinical-explorer/clinicalExplorerStore';
import { ClinicalExplorerLaunchContext } from './clinical-explorer/clinicalExplorerLaunch';
import { listCensusExamRequestCandidates } from '@/features/census/controllers/censusExamRequestController';
import {
  CensusExamOrderDateContext,
  CensusExamRequestCandidatesContext,
} from './exam-orders/examOrderContext';

const LazyCensusLaboratoryMenuEntry = lazyWithRetry(() =>
  import('./CensusLaboratoryMenuEntry').then(module => ({
    default: module.CensusLaboratoryMenuEntry,
  }))
);

const LazyClinicalExplorerMenuEntry = lazyWithRetry(() =>
  import('./clinical-explorer/ClinicalExplorerMenuEntry').then(module => ({
    default: module.ClinicalExplorerMenuEntry,
  }))
);

const LazyCensusExamOrderLauncher = lazyWithRetry(() =>
  import('./exam-orders/CensusExamOrderLauncher').then(module => ({
    default: module.CensusExamOrderLauncher,
  }))
);

// Shown while the explorer's online-only module loads. A plain element, not a Suspense fallback:
// after a fallback React holds the arrived content back 300 ms.
const explorerLoading = (
  <div
    className="h-40 animate-pulse rounded-xl bg-slate-100 motion-reduce:animate-none lg:col-start-2 lg:row-start-1"
    data-testid="clinical-explorer-loading"
  />
);

const LazyCensusRegisterSections = lazyWithRetry(() =>
  import('./CensusRegisterSections').then(module => ({
    default: module.CensusRegisterSections,
  }))
);

/** Isolates syncStatus/lastSyncTime ticks so they never re-render the full census register. */
const CensusOperationalStateBannerSlot: React.FC<{ hasRecord: boolean }> = ({ hasRecord }) => {
  const dailyRecordStatus = useDailyRecordStatus();
  const queueAlerts = useSyncQueueAlertCounts();
  const operationalState = resolveCensusOperationalState({
    branch: 'register',
    bootstrapPhase: dailyRecordStatus.bootstrapPhase,
    syncStatus: dailyRecordStatus.syncStatus,
    hasRecord,
    isAuthenticated: true,
    queuedFailedCount: queueAlerts.failed,
    queuedConflictCount: queueAlerts.conflict,
  });
  return <CensusOperationalStateBanner state={operationalState} />;
};

const EMPTY_BEDS: DailyRecord['beds'] = {};

/** Isolates beds reads for the header attention filter so `scoresAction` stays stable across bed edits. */
const CensusAttentionBarSlot: React.FC<{
  censusIsoDay: string;
  activeFilter: CensusAttentionFilter;
  onFilterChange: (filter: CensusAttentionFilter) => void;
}> = React.memo(function CensusAttentionBarSlot({ censusIsoDay, activeFilter, onFilterChange }) {
  const beds = useOptionalDailyRecordBeds() ?? EMPTY_BEDS;
  return (
    <CensusAttentionBar
      compact
      beds={beds}
      censusIsoDay={censusIsoDay}
      activeFilter={activeFilter}
      onFilterChange={onFilterChange}
    />
  );
});

/** Mounted only while the Clinical Explorer is open so normal census editing skips full-record reads. */
const ClinicalExplorerDerivedDayProvider: React.FC<{
  currentDateString: string;
  children: React.ReactNode;
}> = ({ currentDateString, children }) => {
  const record = useDailyRecordRecord();
  const clinicalDerivedDay = useCensusClinicalDerivedDay(record, currentDateString);
  return (
    <ClinicalDerivedDayProvider value={clinicalDerivedDay}>{children}</ClinicalDerivedDayProvider>
  );
};

interface CensusRegisterContentProps {
  currentDateString: string;
  readOnly: boolean;
  beds: DailyRecord['beds'];
  visibleBeds: BedDefinition[];
  marginStyle: CSSProperties;
  stats: Statistics | null;
  showBedManagerModal: boolean;
  onCloseBedManagerModal: () => void;
  renderMedicalHandoffAction?: RenderCensusMedicalHandoffAction;
  accessProfile?: CensusAccessProfile;
  rayenBootstrapRequestId?: number;
  onRayenBootstrapHandled?: (requestId: number) => void;
}

export const CensusRegisterContent: React.FC<CensusRegisterContentProps> = ({
  currentDateString,
  readOnly,
  beds,
  visibleBeds,
  marginStyle,
  stats,
  showBedManagerModal,
  onCloseBedManagerModal,
  renderMedicalHandoffAction,
  accessProfile = 'default',
  rayenBootstrapRequestId,
  onRayenBootstrapHandled,
}) => {
  const shouldRenderSections = !isSpecialistCensusAccessProfile(accessProfile);
  const shouldRenderDeferredSections = useDeferredCensusEnhancement(shouldRenderSections);
  const onlineStartup = useOnlineStartupReady();
  const isAuxiliaryReady = useDeferredCensusEnhancement(true);
  const [attentionFilter, setAttentionFilter] = useState<CensusAttentionFilter>('all');
  const clearAttentionFilter = useCallback(() => setAttentionFilter('all'), []);
  const isSyncCommit = useIsDailyRecordSyncCommit(currentDateString);
  const editingReadOnly = readOnly || isSyncCommit;
  const explorer = useClinicalExplorerSelection(currentDateString);
  const loadedExplorerView = useLoadedClinicalExplorerView();
  const shouldComputeAuxiliaryData = isAuxiliaryReady || explorer !== null;
  const unifiedRows = useMemo(
    () => (shouldComputeAuxiliaryData ? buildCensusBedRows({ visibleBeds, beds }).unifiedRows : []),
    [shouldComputeAuxiliaryData, visibleBeds, beds]
  );
  const explorerPatients = useMemo(
    () => (shouldComputeAuxiliaryData ? listClinicalExplorerPatients(unifiedRows) : []),
    [shouldComputeAuxiliaryData, unifiedRows]
  );
  const laboratoryCohort = useMemo(
    () =>
      shouldComputeAuxiliaryData
        ? buildCensusLaboratoryCohort(unifiedRows, beds, currentDateString)
        : null,
    [shouldComputeAuxiliaryData, unifiedRows, beds, currentDateString]
  );
  const examRequestCandidates = useMemo(
    () => (shouldComputeAuxiliaryData ? listCensusExamRequestCandidates(unifiedRows) : []),
    [shouldComputeAuxiliaryData, unifiedRows]
  );
  // Same people as the row's laboratory request, which needs clinical editing.
  const examOrderDate = editingReadOnly ? null : currentDateString;
  const firstExplorerBedId = explorerPatients[0]?.bedId;
  const launchExplorer = useMemo(
    () =>
      firstExplorerBedId
        ? () => openClinicalExplorer({ censusDate: currentDateString, bedId: firstExplorerBedId })
        : null,
    [currentDateString, firstExplorerBedId]
  );
  const scoresAction = useMemo(
    () => (
      <CensusAttentionBarSlot
        censusIsoDay={currentDateString}
        activeFilter={attentionFilter}
        onFilterChange={setAttentionFilter}
      />
    ),
    [attentionFilter, currentDateString]
  );

  return (
    <CensusMovementActionsProvider>
      <CensusActionsProvider>
        <CensusPrintHeader currentDateString={currentDateString} />
        {onlineStartup && shouldComputeAuxiliaryData ? (
          <Suspense fallback={null}>
            <LazyClinicalExplorerMenuEntry
              censusDate={currentDateString}
              patients={explorerPatients}
            />
          </Suspense>
        ) : null}
        {onlineStartup && laboratoryCohort ? (
          <Suspense fallback={null}>
            <LazyCensusLaboratoryMenuEntry {...laboratoryCohort} censusDate={currentDateString} />
          </Suspense>
        ) : null}

        {/* The census stays mounted behind the explorer so returning keeps its state and edits. */}
        <ClinicalExplorerLaunchContext.Provider value={launchExplorer}>
          <CensusExamRequestCandidatesContext.Provider value={examRequestCandidates}>
            <CensusExamOrderDateContext.Provider value={examOrderDate}>
              <div
                className="census-register space-y-4"
                data-sync-commit={(!readOnly && isSyncCommit) || undefined}
                style={marginStyle}
                hidden={explorer !== null}
              >
                <CensusOperationalStateBannerSlot hasRecord={Boolean(beds)} />
                <CensusStaffHeader
                  selectedDate={currentDateString}
                  readOnly={readOnly}
                  stats={stats}
                  accessProfile={accessProfile}
                  visibleBeds={visibleBeds}
                  renderMedicalHandoffAction={renderMedicalHandoffAction}
                  rayenBootstrapRequestId={rayenBootstrapRequestId}
                  onRayenBootstrapHandled={onRayenBootstrapHandled}
                />

                <CensusTableHiddenContext.Provider value={explorer !== null}>
                  <CensusRegisterMainContent
                    currentDateString={currentDateString}
                    readOnly={editingReadOnly}
                    accessProfile={accessProfile}
                    attentionFilter={attentionFilter}
                    onClearAttentionFilter={clearAttentionFilter}
                    scoresAction={scoresAction}
                  />
                </CensusTableHiddenContext.Provider>

                {shouldRenderDeferredSections ? (
                  <Suspense
                    fallback={
                      <div
                        className="h-20 animate-pulse rounded-xl bg-slate-100"
                        data-testid="census-register-sections-loading"
                      />
                    }
                  >
                    <LazyCensusRegisterSections
                      readOnly={readOnly}
                      showBedManagerModal={showBedManagerModal}
                      onCloseBedManagerModal={onCloseBedManagerModal}
                      accessProfile={accessProfile}
                    />
                  </Suspense>
                ) : null}
              </div>
            </CensusExamOrderDateContext.Provider>
          </CensusExamRequestCandidatesContext.Provider>
          {isAuxiliaryReady && examOrderDate && explorer === null && (
            <Suspense fallback={null}>
              <LazyCensusExamOrderLauncher
                censusDate={examOrderDate}
                candidates={examRequestCandidates}
              />
            </Suspense>
          )}
        </ClinicalExplorerLaunchContext.Provider>
        {explorer ? (
          <section
            data-clinical-explorer-open=""
            aria-label="Explorador clínico"
            className="flex flex-col gap-3 lg:grid lg:grid-cols-[240px_minmax(0,1fr)] lg:items-start"
            style={marginStyle}
          >
            {/* The way back never depends on the online-only chunk: it stays here while the body
              loads, if it cannot load, and once it is open. */}
            <ClinicalExplorerBar bedId={explorer.bedId} />
            <ErrorBoundary
              resetKeys={[explorer.bedId]}
              fallbackRender={() => (
                <p
                  role="alert"
                  className="text-[12px] text-slate-600 lg:col-start-2 lg:row-start-1"
                >
                  No se pudo abrir el explorador. Revisa la conexión y vuelve a intentarlo.
                </p>
              )}
            >
              <Suspense fallback={explorerLoading}>
                {loadedExplorerView === undefined ? (
                  explorerLoading
                ) : (
                  <ClinicalExplorerDerivedDayProvider currentDateString={currentDateString}>
                    {/* Loaded: the module's own component, stable for the page. Failed: the lazy copy
                      with its chunk recovery. */}
                    {React.createElement(loadedExplorerView ?? LazyClinicalExplorerView, {
                      censusDate: currentDateString,
                      bedId: explorer.bedId,
                      patients: explorerPatients,
                    })}
                  </ClinicalExplorerDerivedDayProvider>
                )}
              </Suspense>
            </ErrorBoundary>
          </section>
        ) : null}
      </CensusActionsProvider>
    </CensusMovementActionsProvider>
  );
};
