import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { CMAData } from '@/types/domain/movements';
import { tombstoneMovementsWhere } from '@/domain/movements/movementTombstonePolicy';
import { matchesRestoredPatientDestination } from '@/features/census/controllers/movementUndoIdentityPolicy';

export type UndoCmaTargetBlockReason = 'BED_NOT_FOUND' | 'MAIN_BED_BLOCKED' | 'MAIN_BED_OCCUPIED';

export const resolveUndoCmaTargetError = (
  record: DailyRecord,
  item: CMAData
): { code: UndoCmaTargetBlockReason; message: string } | null => {
  if (!item.originalBedId || !item.originalData) {
    return null;
  }

  const bedId = item.originalBedId;
  const currentBed = record.beds[bedId];
  if (!currentBed) {
    return {
      code: 'BED_NOT_FOUND',
      message: 'No se pudo restaurar el egreso CMA porque la cama asociada ya no existe.',
    };
  }
  if (currentBed.isBlocked) {
    return {
      code: 'MAIN_BED_BLOCKED',
      message: `No se puede deshacer el egreso CMA de ${item.patientName} porque la cama ${bedId} está bloqueada.`,
    };
  }
  if (currentBed.patientName?.trim() || currentBed.clinicalCrib?.patientName?.trim()) {
    return {
      code: 'MAIN_BED_OCCUPIED',
      message: `No se puede deshacer el egreso CMA de ${item.patientName} porque la cama ${bedId} ya está ocupada por otro paciente.`,
    };
  }

  return null;
};

export const buildUndoCmaPatch = (record: DailyRecord, item: CMAData): DailyRecordPatch | null => {
  if (!item.originalBedId || !item.originalData) {
    return null;
  }

  if (resolveUndoCmaTargetError(record, item)) {
    return null;
  }

  const bedId = item.originalBedId;
  const updatedBed = item.originalData;

  return {
    [`beds.${bedId}`]: updatedBed,
    discharges: tombstoneMovementsWhere(record.discharges, discharge =>
      matchesRestoredPatientDestination(discharge, bedId, updatedBed)
    ),
    transfers: tombstoneMovementsWhere(record.transfers, transfer =>
      matchesRestoredPatientDestination(transfer, bedId, updatedBed)
    ),
    cma: tombstoneMovementsWhere(
      record.cma,
      cma => cma.id === item.id || matchesRestoredPatientDestination(cma, bedId, updatedBed)
    ),
  } as DailyRecordPatch;
};
