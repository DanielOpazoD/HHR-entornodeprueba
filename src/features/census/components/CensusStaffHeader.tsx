import React, { Suspense } from 'react';
import { createPortal } from 'react-dom';
import type { Statistics } from '@/features/census/types/statistics';
import { StaffSelector } from './StaffSelector';
import { BaseModal } from '@/components/shared/BaseModal';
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
    <div className="flex w-full flex-col items-center gap-2 animate-fade-in has-[[data-overlay-open]]:relative has-[[data-overlay-open]]:z-40">
      <div className="flex w-full flex-col items-stretch gap-2">
        <div
          className={`census-toolbar flex flex-wrap items-stretch justify-center gap-2 xl:flex-nowrap ${!readOnly && !readModel.specialistAccess ? 'census-toolbar-with-sync' : ''}`}
          data-testid="census-staff-and-sync"
        >
          {!readModel.specialistAccess && (
            <div className="census-toolbar-staff flex max-w-full flex-wrap items-stretch justify-center gap-2">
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
            </div>
          )}

          {!readOnly && !readModel.specialistAccess && (
            <div className="census-toolbar-sync w-60 max-w-full shrink-0 self-stretch">
              <Suspense fallback={<RayenOperationsLoadingCard />}>
                <RayenImportButton
                  selectedDate={selectedDate}
                  autoStartRequestId={rayenBootstrapRequestId}
                  onAutoStartHandled={onRayenBootstrapHandled}
                />
              </Suspense>
            </div>
          )}

          {/* Combined Stats Summary Card */}
          <div className="census-toolbar-summary flex min-w-0 max-w-full shrink-0 flex-wrap items-stretch justify-center gap-2 sm:flex-nowrap">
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
              <BaseModal
                isOpen
                onClose={closeDetail}
                title={`Configuración detallada ${activeDetail.role === 'nurse' ? 'Enfermería' : 'TENS'}`}
                size="3xl"
                variant="white"
              >
                <p role="status">Cargando dotación…</p>
              </BaseModal>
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
