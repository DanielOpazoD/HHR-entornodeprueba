import { deepClone } from '@/utils/deepClone';
import { tombstoneMovementsWhere } from '@/domain/movements/movementTombstonePolicy';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { PatientData } from '@/types/domain/patient';

import type { CMAData } from '@/types/domain/movements';

import type { ControllerConfirmDescriptor } from '@/features/census/types/confirmDescriptor';
import {
  type ControllerResult,
  failWithCode,
  ok,
} from '@/features/census/controllers/controllerResult';
import { matchesRestoredPatientDestination } from '@/features/census/controllers/patientMovementUndoController';

export interface CmaUndoRuntimeActions {
  confirm: (options: ControllerConfirmDescriptor) => Promise<boolean>;
  updatePatientMultiple: (bedId: string, fields: Partial<PatientData>) => void;
  deleteCMA: (id: string) => void;
  undoCMA?: (item: CMAData) => void;
  beds?: Record<string, PatientData | undefined> | null;
}

export interface CmaDeleteRuntimeActions {
  confirm: (options: ControllerConfirmDescriptor) => Promise<boolean>;
  deleteCMA: (id: string) => void;
}

export type CmaUndoOutcome = 'not_restorable' | 'cancelled' | 'restored';
export type CmaUndoRuntimeResult = ControllerResult<
  { outcome: CmaUndoOutcome },
  'CONFIRMATION_FAILED' | 'MAIN_BED_OCCUPIED' | 'MAIN_BED_BLOCKED'
>;
export type CmaDeleteOutcome = 'cancelled' | 'deleted';
export type CmaDeleteRuntimeResult = ControllerResult<
  { outcome: CmaDeleteOutcome },
  'CONFIRMATION_FAILED'
>;

export const NO_ORIGINAL_DATA_DIALOG: ControllerConfirmDescriptor = {
  title: 'No se puede deshacer',
  message:
    'Este registro no tiene datos originales guardados. Fue creado antes de que se implementara esta función.',
  confirmText: 'Entendido',
  cancelText: '',
  variant: 'warning',
};

export const buildRestoreCmaDialog = (item: CMAData): ControllerConfirmDescriptor => ({
  title: 'Deshacer Egreso CMA',
  message: `¿Restaurar a ${item.patientName} a la cama ${item.originalBedId}?`,
  confirmText: 'Sí, restaurar',
  cancelText: 'Cancelar',
  variant: 'warning',
});

export const buildDeleteCmaDialog = (item: CMAData): ControllerConfirmDescriptor => ({
  title: 'Eliminar registro CMA',
  message: `Esta acción eliminará el registro CMA de ${item.patientName || 'este paciente'}. ¿Deseas continuar?`,
  confirmText: 'Eliminar',
  cancelText: 'Cancelar',
  variant: 'danger',
});

export const executeUndoCmaController = async (
  item: CMAData,
  actions: CmaUndoRuntimeActions
): Promise<CmaUndoRuntimeResult> => {
  if (!item.originalBedId || !item.originalData) {
    try {
      await actions.confirm(NO_ORIGINAL_DATA_DIALOG);
    } catch {
      return failWithCode(
        'CONFIRMATION_FAILED',
        'No se pudo abrir la confirmación de deshacer CMA.'
      );
    }

    return ok({ outcome: 'not_restorable' });
  }

  const targetBed = actions.beds?.[item.originalBedId];
  if (targetBed?.isBlocked) {
    return failWithCode(
      'MAIN_BED_BLOCKED',
      `No se puede deshacer el egreso CMA de ${item.patientName} porque la cama ${item.originalBedId} está bloqueada.`
    );
  }
  if (targetBed?.patientName?.trim() || targetBed?.clinicalCrib?.patientName?.trim()) {
    return failWithCode(
      'MAIN_BED_OCCUPIED',
      `No se puede deshacer el egreso CMA de ${item.patientName} porque la cama ${item.originalBedId} ya está ocupada por otro paciente.`
    );
  }

  let confirmed = false;
  try {
    confirmed = await actions.confirm(buildRestoreCmaDialog(item));
  } catch {
    return failWithCode('CONFIRMATION_FAILED', 'No se pudo confirmar el deshacer CMA.');
  }

  if (!confirmed) {
    return ok({ outcome: 'cancelled' });
  }

  if (actions.undoCMA) {
    actions.undoCMA(item);
  } else {
    actions.updatePatientMultiple(item.originalBedId, item.originalData);
    actions.deleteCMA(item.id);
  }

  return ok({ outcome: 'restored' });
};

export const executeDeleteCmaController = async (
  item: CMAData,
  actions: CmaDeleteRuntimeActions
): Promise<CmaDeleteRuntimeResult> => {
  let confirmed = false;
  try {
    confirmed = await actions.confirm(buildDeleteCmaDialog(item));
  } catch {
    return failWithCode('CONFIRMATION_FAILED', 'No se pudo confirmar la eliminación CMA.');
  }

  if (!confirmed) {
    return ok({ outcome: 'cancelled' });
  }

  actions.deleteCMA(item.id);

  return ok({ outcome: 'deleted' });
};

interface CmaEpisodeMovementData<PatientSnapshot> {
  clinicalEpisodeId?: string;
  originalData?: PatientSnapshot;
}

interface PatientEpisodeSnapshot {
  clinicalEpisodeId?: string;
}

export const buildCmaEpisodeMovementFields = <PatientSnapshot extends PatientEpisodeSnapshot>(
  data: CmaEpisodeMovementData<PatientSnapshot>,
  sourcePatient?: PatientSnapshot | null
): Partial<
  Pick<CmaEpisodeMovementData<PatientSnapshot>, 'clinicalEpisodeId' | 'originalData'>
> => ({
  clinicalEpisodeId: data.clinicalEpisodeId || sourcePatient?.clinicalEpisodeId,
  originalData: data.originalData || (sourcePatient ? deepClone(sourcePatient) : undefined),
});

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
