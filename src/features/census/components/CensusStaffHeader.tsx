import { useCensusSyncProtection } from '@/hooks/useCensusSyncProtection';
import React, { Suspense } from 'react';
import { createPortal } from 'react-dom';
import type { Statistics } from '@/features/census/types/statistics';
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
import { useCensusStaffActions } from '../hooks/useCensusStaffActions';
import { useStaffContext } from '@/context/StaffContext';
import { useOnlineStartupReady } from '@/hooks/useDeferredStartupReady';
import { usePostRemoteStartupReady } from '@/context/PostRemoteStartupContext';
import { buildCensusStaffHeaderReadModel } from '@/features/census/controllers/censusStaffHeaderReadModel';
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
} from '@/features/census/contracts/censusMedicalHandoffAction';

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
  const beds = useDailyRecordBeds();
  const staffData = useDailyRecordStaff();
  const movementsData = useDailyRecordMovements();

  const { updateShiftStaff, updateDetailedStaffing } = useCensusStaffActions();
  const { nursesList, tensList, professionalsCatalog = [] } = useStaffContext();
  const syncProtected = useCensusSyncProtection();
  const onlineStartup = useOnlineStartupReady();
  const postRemoteStartupReady = usePostRemoteStartupReady();
  const [activeDetail, setActiveDetail] = React.useState<{
    role: DetailedStaffingRole;
    date: string;
  } | null>(null);
  const recordDate = staffData?.date;
  const openDetail = (role: DetailedStaffingRole) => {
    if (recordDate && canEditDetail) setActiveDetail({ role, date: recordDate });
  };
  const closeDetail = () => setActiveDetail(null);
  const readModel = buildCensusStaffHeaderReadModel({
    readOnly,
    stats,
    accessProfile,
    beds,
    recordDate,
    staffData,
    movementsData,
  });
  const canEditDetail = !readOnly && !readModel.specialistAccess;
  const detailScopeKey = canEditDetail && recordDate ? recordDate : null;
  const [prevDetailScopeKey, setPrevDetailScopeKey] = React.useState(detailScopeKey);
  if (prevDetailScopeKey !== detailScopeKey) {
    // Discard the edit intent when its date or edit access changes.
    setPrevDetailScopeKey(detailScopeKey);
    if (activeDetail !== null) setActiveDetail(null);
  }

  return (
    // animate-fade-in crea un stacking context propio (z auto), así que los
    // popovers de la barra (monitor Eloísa, chip de pendientes) quedaban
    // DEBAJO de la tabla aunque la barra suba a z-70. La elevación es
    // CONDICIONAL (has-[[data-overlay-open]], atributo que la barra publica
    // solo con un popover abierto): un z estático aquí tapaba los menús del
    // toolbar y de la primera fila que solapan el header (cazado por e2e).
    <div className="census-staff-header flex w-full flex-col items-center gap-2 animate-fade-in has-[[data-overlay-open]]:relative has-[[data-overlay-open]]:z-40">
      <div className="flex w-full flex-col items-stretch gap-1.5">
        <div
          className={`census-toolbar flex flex-wrap items-stretch justify-center gap-1.5 xl:flex-nowrap ${!readOnly && !readModel.specialistAccess ? 'census-toolbar-with-sync' : ''}`}
          data-testid="census-staff-and-sync"
        >
          {!readModel.specialistAccess && (
            <fieldset
              disabled={syncProtected}
              className="census-toolbar-staff min-w-0 flex max-w-full flex-wrap items-stretch justify-center gap-1.5"
            >
              <StaffSelector
                role="nurse"
                dayShift={readModel.staffSelectorsState.nursesDayShift}
                nightShift={readModel.staffSelectorsState.nursesNightShift}
                catalog={nursesList}
                onUpdate={updateShiftStaff}
                shiftIndicators={readModel.staffIndicatorsState.nurseIndicators}
                onOpenDetailedStaffing={readOnly ? undefined : () => openDetail('nurse')}
                className={`self-stretch ${readModel.selectorsClassName}`}
              />
              <StaffSelector
                role="tens"
                dayShift={readModel.staffSelectorsState.tensDayShift}
                nightShift={readModel.staffSelectorsState.tensNightShift}
                catalog={tensList}
                onUpdate={updateShiftStaff}
                shiftIndicators={readModel.staffIndicatorsState.tensIndicators}
                onOpenDetailedStaffing={readOnly ? undefined : () => openDetail('tens')}
                className={`self-stretch ${readModel.selectorsClassName}`}
              />
            </fieldset>
          )}

          {!readOnly && !readModel.specialistAccess && (
            <div className="census-toolbar-sync relative isolate has-[[data-overlay-open]]:z-10 w-60 max-w-full shrink-0 self-stretch">
              {/* Keep shortcuts mounted while the synchronization controls load or retry. */}
              <EloisaLinksButton />
              {(onlineStartup && postRemoteStartupReady) || Boolean(rayenBootstrapRequestId) ? (
                <Suspense fallback={<RayenOperationsLoadingCard />}>
                  <RayenImportButton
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
            {readModel.showSummary && stats && (
              <CensusSummarySwitcher
                date={recordDate ?? selectedDate ?? ''}
                stats={stats}
                discharges={readModel.movementSummaryState.discharges}
                transfers={readModel.movementSummaryState.transfers}
                cmaCount={readModel.movementSummaryState.cmaCount}
                newAdmissions={readModel.movementSummaryState.admissionsCount}
              />
            )}
            {readModel.showSummary && stats && <MoaCompanionSlot />}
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

      {canEditDetail &&
        activeDetail &&
        activeDetail.date === recordDate &&
        readModel.staffDetailsState && (
          <Suspense
            fallback={
              <div
                className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-[1px]"
                role="dialog"
                aria-modal="true"
                aria-label={`Configuración detallada ${activeDetail.role === 'nurse' ? 'Enfermería' : 'TENS'}`}
                onClick={event => {
                  if (event.target === event.currentTarget) closeDetail();
                }}
              >
                <div className="w-full max-w-3xl rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-slate-800">
                      {`Configuración detallada ${activeDetail.role === 'nurse' ? 'Enfermería' : 'TENS'}`}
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
              </div>
            }
          >
            <StaffShiftDetailsModal
              isOpen={true}
              onClose={closeDetail}
              role={activeDetail.role}
              initialShift="day"
              recordDate={activeDetail.date}
              detail={readModel.staffDetailsState}
              nursesList={nursesList}
              tensList={tensList}
              onSave={updateDetailedStaffing}
            />
          </Suspense>
        )}
    </div>
  );
});
