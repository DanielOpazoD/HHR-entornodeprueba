import type { DischargeData, TransferData } from '@/types/domain/movements';
import type { ShiftType } from '@/types/domain/dailyRecord';
import type {
  DailyRecordBedLayoutState,
  DailyRecordDateRef,
} from '@/types/domain/dailyRecordSlices';
import type { HandoffDailyRecordContract } from './recordContracts';
import {
  isAdmittedDuringShift,
  isWithinDayShift,
  resolveClinicalDayBounds,
} from '@/utils/clinicalDayUtils';
import {
  filterCmaForCensusExport,
  filterDischargesForCensusExport,
  filterTransfersForCensusExport,
} from '@/domain/movements/movementExportDatePolicy';

interface BedDescriptor {
  id: string;
  isExtra?: boolean;
}

/** Fixed beds always; an extra bed only while the day has it active. */
export const getVisibleHandoffBeds = <TBed extends BedDescriptor>(
  record: Partial<Pick<DailyRecordBedLayoutState, 'activeExtraBeds'>> | null,
  beds: TBed[]
): TBed[] => {
  if (!record) return [];

  const activeExtras = record.activeExtraBeds || [];
  return beds.filter(bed => !bed.isExtra || activeExtras.includes(bed.id));
};

/** A blocked bed always shows; an occupied bed shows when its patient was there during the shift. */
export const shouldShowHandoffPatient = (
  record: (DailyRecordDateRef & Pick<DailyRecordBedLayoutState, 'beds'>) | null,
  bedId: string,
  selectedShift: ShiftType
): boolean => {
  if (!record) return false;

  const patient = record.beds[bedId];
  if (!patient) return false;
  if (patient.isBlocked) return true;
  if (!patient.patientName) return false;

  return isAdmittedDuringShift(
    record.date,
    patient.admissionDate,
    patient.admissionTime,
    selectedShift
  );
};

export const resolveTransferDestinationLabel = (
  transfer: Pick<TransferData, 'receivingCenter' | 'receivingCenterOther'>
): string =>
  transfer.receivingCenter === 'Otro'
    ? transfer.receivingCenterOther || 'Otro'
    : transfer.receivingCenter;

// La entrega médica abarca el día completo. Enfermería usa el turno de la fecha del censo.
export function handoffMovements(
  record: Partial<Pick<HandoffDailyRecordContract, 'date' | 'discharges' | 'transfers' | 'cma'>>,
  shift?: ShiftType
) {
  const bounds = shift && record.date ? resolveClinicalDayBounds(record.date) : undefined;
  const inShift = (movement: DischargeData | TransferData) => {
    if (!shift) return true;
    // En vísperas de fin de semana la misma hora puede corresponder a dos fechas.
    const nextMorning = bounds && movement.movementDate === bounds.nextDay;
    const day = !nextMorning && isWithinDayShift(movement.time, bounds?.dayStartMinutes);
    return day === (shift === 'day');
  };
  return {
    discharges: filterDischargesForCensusExport(record.discharges, record.date).filter(inShift),
    transfers: filterTransfersForCensusExport(record.transfers, record.date).filter(inShift),
    cma: shift === 'night' ? [] : filterCmaForCensusExport(record.cma, record.date),
  };
}
