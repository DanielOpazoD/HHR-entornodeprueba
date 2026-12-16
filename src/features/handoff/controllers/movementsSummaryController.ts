import type { TransferData } from '@/types/domain/movements';
import type { ShiftType } from '@/types/domain/dailyRecord';
import type { HandoffDailyRecordContract } from '@/domain/handoff/recordContracts';
import { handoffMovements } from '@/domain/handoff/handoffReport';

export const resolveTransferEscortLabel = (
  transfer: Pick<TransferData, 'evacuationMethod' | 'transferEscort'>
): string => (transfer.evacuationMethod === 'Aerocardal' ? '-' : transfer.transferEscort || '-');

export const buildMovementsSummaryViewModel = ({
  record,
  selectedShift,
}: {
  record: Partial<Pick<HandoffDailyRecordContract, 'date' | 'discharges' | 'transfers' | 'cma'>>;
  selectedShift: ShiftType;
}) => {
  const day = selectedShift === 'day';
  const { discharges, transfers, cma } = handoffMovements(record, selectedShift);
  return {
    discharges: {
      items: discharges,
      emptyMessage: day
        ? 'No hay altas registradas en este turno.'
        : 'No hay altas registradas durante la noche.',
    },
    transfers: {
      items: transfers,
      emptyMessage: day
        ? 'No hay traslados registrados en este turno.'
        : 'No hay traslados registrados durante la noche.',
    },
    cma: {
      items: cma,
      emptyMessage: day ? 'No hay pacientes de CMA hoy.' : 'CMA solo aplica para turno de día.',
    },
  };
};
