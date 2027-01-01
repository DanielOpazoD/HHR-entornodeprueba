import { CensusActionCommandsContext } from '../context/censusActionContexts';
import { useCensusSyncProtection } from '@/hooks/useCensusSyncProtection';
import React, { Suspense } from 'react';
import { createPortal } from 'react-dom';
import type { CensusStatistics as Statistics } from '@/services/calculations/statsCalculator';
import { StaffSelector } from './StaffSelector';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
const StaffShiftDetailsModal = lazyWithRetry(() =>
  import('./StaffShiftDetailsModal').then(module => ({ default: module.StaffShiftDetailsModal }))
);
import { CensusSummarySwitcher } from './CensusSummarySwitcher';
import { MoaCompanionSlot } from '@/features/census/components/moa/MoaCompanionSlot';
import {
  useDailyRecordBeds,
  useDailyRecordRecord,
  useDailyRecordStaff,
  useDailyRecordMovements,
} from '@/context/DailyRecordContext';
import { useCensusToolbarMenuTarget } from '@/context/CensusToolbarMenuTargetContext';
import { useCensusStaffActions } from '../hooks/useShiftStaffManagement';
import { useStaffContext } from '@/context/StaffContext';
import { useOnlineStartupReady } from '@/hooks/useDeferredStartupReady';
import { usePostRemoteStartupReady } from '@/context/PostRemoteStartupContext';
import {
  resolveAdmissionsCountForRecord,
  resolveHeaderStaff,
  resolveMovementSummaryState,
} from '../controllers/censusStaffHeaderController';
import { isSpecialistCensusAccessProfile } from '@/shared/access/censusAccessProfile';
import type { CensusAccessProfile } from '@/shared/access/censusAccessProfile';
import type { DetailedStaffingRole } from '@/types/domain/dailyRecordStaffingDetails';
// Keep the first paint responsive and recover interrupted panel downloads without
// automatically reloading an editable census.
const RayenImportButton = lazyWithRetry(() =>
  import('@/features/rayen-import/RayenImportButton').then(module => ({
    default: module.RayenImportButton,
  }))
);
import { EloisaLinksButton } from './EloisaLinksButton';
import { RayenOperationsLoadingCard } from './RayenOperationsLoadingCard';
import type { BedDefinition } from '@/types/domain/beds';
import type {
  CensusMedicalHandoffActionContext,
  RenderCensusMedicalHandoffAction,
} from '@/features/census/types/censusMedicalHandoffAction';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';
import { CENSUS_STAFF_HEADER_LAYER_VARIABLES } from './censusLayers';

type CensusMedicalHandoffPortalProps = Pick<
  CensusMedicalHandoffActionContext,
  'visibleBeds' | 'professionalsCatalog'
> & {
  renderAction: RenderCensusMedicalHandoffAction;
};

/** Only the medical handoff action needs every revision of the full record. */
const CensusMedicalHandoffPortal = ({
  renderAction,
  ...context
}: CensusMedicalHandoffPortalProps) => {
  const record = useDailyRecordRecord();
  const target = useCensusToolbarMenuTarget();
  return target && record ? createPortal(renderAction({ ...context, record }), target) : null;
};

interface CensusStaffHeaderProps {
  selectedDate?: string;
  readOnly?: boolean;
  stats: Statistics | null;
  accessProfile?: CensusAccessProfile;
  visibleBeds?: readonly BedDefinition[];
  renderMedicalHandoffAction?: RenderCensusMedicalHandoffAction;
  rayenBootstrapRequestId?: number;
  onRayenBootstrapHandled?: (requestId: number) => void;
}

/**
 * CensusStaffHeader
 * Displays staff selectors (Nurse/TENS) and summary statistics.
 * Optimized to consume fragmented context.
 */
export const CensusStaffHeader = React.memo(function CensusStaffHeader({
  selectedDate,
  readOnly = false,
  stats,
  accessProfile = 'default',
  visibleBeds = [],
  renderMedicalHandoffAction,
  rayenBootstrapRequestId,
  onRayenBootstrapHandled,
}: CensusStaffHeaderProps) {
  const commands = React.useContext(CensusActionCommandsContext);
  const beds = useDailyRecordBeds();
  const staffData = useDailyRecordStaff();
  const movementsData = useDailyRecordMovements();

  const { professionalsCatalog = [] } = useStaffContext();
  const onlineStartup = useOnlineStartupReady();
  const postRemoteStartupReady = usePostRemoteStartupReady();
  const recordDate = staffData?.date;
  const specialistAccess = isSpecialistCensusAccessProfile(accessProfile);
  const canSync = !readOnly && !specialistAccess;
  const summary =
    stats && !specialistAccess
      ? resolveMovementSummaryState({
          ...movementsData,
          admissionsCount: resolveAdmissionsCountForRecord({ beds, recordDate }),
        })
      : null;
  return (
    // animate-fade-in crea un contexto de apilamiento propio (sin capa), así que los popovers de
    // la barra (monitor Eloísa, chip de pendientes) y los nombres de dotación quedaban DEBAJO de
    // la cabecera fija del censo. La elevación es CONDICIONAL y sale de CENSUS_TABLE_LAYER:
    // `staffHeaderOverlay` solo con [data-overlay-open], y `staffHeaderHint` solo al pasar el
    // puntero o el foco por un selector con nombre. Una capa estática taparía menús de la barra
    // y de la primera fila (cazado por e2e).
    <div
      className="census-staff-header flex w-full flex-col items-center gap-2 animate-fade-in has-[[data-staff-hint-anchor]:hover]:relative has-[[data-staff-hint-anchor]:hover]:z-[var(--census-staff-hint-layer)] has-[[data-staff-hint-anchor]:focus-within]:relative has-[[data-staff-hint-anchor]:focus-within]:z-[var(--census-staff-hint-layer)] has-[[data-overlay-open]]:relative has-[[data-overlay-open]]:z-[var(--census-staff-overlay-layer)]"
      style={CENSUS_STAFF_HEADER_LAYER_VARIABLES}
    >
      <div className="flex w-full flex-col items-stretch gap-1.5">
        <div
          className={`census-toolbar flex flex-wrap items-stretch justify-center gap-1.5 xl:flex-nowrap ${canSync ? 'census-toolbar-with-sync' : ''}`}
          data-testid="census-staff-and-sync"
        >
          {!specialistAccess && (
            <StaffShifts
              key={readOnly ? 'readonly' : recordDate}
              staff={staffData}
              readOnly={readOnly}
            />
          )}
          {canSync && (
            <div className="census-toolbar-sync relative isolate has-[[data-overlay-open]]:z-10 w-60 max-w-full shrink-0 self-stretch">
              {/* Keep shortcuts mounted while the synchronization controls load or retry. */}
              <EloisaLinksButton />
              {(onlineStartup && postRemoteStartupReady) || Boolean(rayenBootstrapRequestId) ? (
                <Suspense fallback={<RayenOperationsLoadingCard />}>
                  <RayenImportButton
                    onReviewExit={commands?.handleRowAction}
                    selectedDate={selectedDate}
                    autoStartRequestId={rayenBootstrapRequestId}
                    onAutoStartHandled={onRayenBootstrapHandled}
                  />
                </Suspense>
              ) : (
                <RayenOperationsLoadingCard offline={!onlineStartup} />
              )}
            </div>
          )}

          {/* Combined Stats Summary Card */}
          <div className="census-toolbar-summary relative flex min-w-0 max-w-full shrink-0 flex-wrap items-start justify-center gap-2 sm:flex-nowrap">
            {summary && stats && (
              <CensusSummarySwitcher
                date={recordDate ?? selectedDate ?? ''}
                stats={stats}
                discharges={summary.discharges}
                transfers={summary.transfers}
                cmaCount={summary.cmaCount}
                newAdmissions={summary.admissionsCount}
              />
            )}
            {summary && stats && <MoaCompanionSlot />}
          </div>
        </div>
      </div>

      {renderMedicalHandoffAction && (
        <CensusMedicalHandoffPortal
          renderAction={renderMedicalHandoffAction}
          visibleBeds={visibleBeds}
          professionalsCatalog={professionalsCatalog}
        />
      )}
    </div>
  );
});

// Patient revisions update the summary, but the shift selectors only depend on staffing.
const StaffShifts = React.memo(function StaffShifts({
  staff,
  readOnly,
}: {
  staff: ReturnType<typeof useDailyRecordStaff>;
  readOnly: boolean;
}) {
  const { nursesList, tensList } = useStaffContext();
  const { updateShiftStaff, updateDetailedStaffing } = useCensusStaffActions();
  const syncProtected = useCensusSyncProtection();
  const { staffSelectorsState, staffIndicatorsState, staffDetailsState } =
    resolveHeaderStaff(staff);
  const [role, setRole] = React.useState<DetailedStaffingRole | null>(null);
  const closeDetail = () => setRole(null);
  const selectorsClassName = readOnly
    ? 'self-stretch pointer-events-none opacity-80'
    : 'self-stretch';
  return (
    <>
      {' '}
      <fieldset
        disabled={syncProtected}
        className="census-toolbar-staff relative min-w-0 flex max-w-full flex-wrap items-stretch justify-center gap-1.5 hover:z-20 focus-within:z-20"
      >
        <StaffSelector
          role="nurse"
          dayShift={staffSelectorsState.nursesDayShift}
          nightShift={staffSelectorsState.nursesNightShift}
          catalog={nursesList}
          onUpdate={updateShiftStaff}
          shiftIndicators={staffIndicatorsState.nurseIndicators}
          onOpenDetailedStaffing={readOnly ? undefined : () => setRole('nurse')}
          className={selectorsClassName}
        />
        <StaffSelector
          role="tens"
          dayShift={staffSelectorsState.tensDayShift}
          nightShift={staffSelectorsState.tensNightShift}
          catalog={tensList}
          onUpdate={updateShiftStaff}
          shiftIndicators={staffIndicatorsState.tensIndicators}
          onOpenDetailedStaffing={readOnly ? undefined : () => setRole('tens')}
          className={selectorsClassName}
        />
      </fieldset>
      {role && !readOnly && staff?.date && staffDetailsState && (
        <Suspense
          // Por portal y en la capa modal: dentro de la cabecera (contexto propio por su animación)
          // el velo quedaba recortado a ella y bajo la barra de fecha y la navegación.
          fallback={createPortal(
            <div
              style={{ zIndex: LAYER_Z_INDEX.modal }}
              className="fixed inset-0 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-[1px]"
              role="dialog"
              aria-modal="true"
              aria-label={`Configuración detallada ${role === 'nurse' ? 'Enfermería' : 'TENS'}`}
              onClick={event => {
                if (event.target === event.currentTarget) closeDetail();
              }}
            >
              <div className="w-full max-w-3xl rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-slate-800">
                    {`Configuración detallada ${role === 'nurse' ? 'Enfermería' : 'TENS'}`}
                  </h2>
                  <button
                    type="button"
                    onClick={closeDetail}
                    aria-label="Cerrar modal"
                    className="rounded-md px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 hover:text-slate-700"
                  >
                    ✕
                  </button>
                </div>
                <p role="status" className="text-xs text-slate-600">
                  Cargando dotación…
                </p>
              </div>
            </div>,
            document.body
          )}
        >
          <StaffShiftDetailsModal
            isOpen={true}
            onClose={closeDetail}
            role={role}
            initialShift="day"
            recordDate={staff.date}
            detail={staffDetailsState}
            nursesList={nursesList}
            tensList={tensList}
            onSave={updateDetailedStaffing}
          />
        </Suspense>
      )}
    </>
  );
});
