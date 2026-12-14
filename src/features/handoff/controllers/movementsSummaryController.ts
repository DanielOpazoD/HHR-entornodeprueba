import type { DischargeData, TransferData } from '@/types/domain/movements';
import type { ShiftType } from '@/types/domain/dailyRecord';
import { isWithinDayShift } from '@/utils/clinicalDayUtils';
import type { HandoffDailyRecordContract } from '@/domain/handoff/recordContracts';
import { getActiveCma, isMovementDeleted } from '@/domain/movements/movementTombstonePolicy';

export const resolveTransferDestinationLabel = (
  transfer: Pick<TransferData, 'receivingCenter' | 'receivingCenterOther'>
): string =>
  transfer.receivingCenter === 'Otro'
    ? transfer.receivingCenterOther || 'Otro'
    : transfer.receivingCenter;

export const resolveTransferEscortLabel = (
  transfer: Pick<TransferData, 'evacuationMethod' | 'transferEscort'>
): string => (transfer.evacuationMethod === 'Aerocardal' ? '-' : transfer.transferEscort || '-');

export const buildMovementsSummaryViewModel = ({
  record,
  selectedShift,
}: {
  record: Partial<Pick<HandoffDailyRecordContract, 'discharges' | 'transfers' | 'cma'>>;
  selectedShift: ShiftType;
}) => {
  const day = selectedShift === 'day';
  // isWithinDayShift incluye los movimientos antiguos sin hora en el turno largo.
  const inShift = (movement: DischargeData | TransferData) =>
    !isMovementDeleted(movement) && isWithinDayShift(movement.time) === day;

  return {
    discharges: {
      items: record.discharges?.filter(inShift) ?? [],
      emptyMessage: day
        ? 'No hay altas registradas en este turno.'
        : 'No hay altas registradas durante la noche.',
    },
    transfers: {
      items: record.transfers?.filter(inShift) ?? [],
      emptyMessage: day
        ? 'No hay traslados registrados en este turno.'
        : 'No hay traslados registrados durante la noche.',
    },
    cma: {
      items: day ? getActiveCma(record.cma) : [],
      emptyMessage: day ? 'No hay pacientes de CMA hoy.' : 'CMA solo aplica para turno de día.',
    },
  };
};
