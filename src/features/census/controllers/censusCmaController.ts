import { deepClone } from '@/utils/deepClone';
import type { PatientData } from '@/types/domain/patient';

import type { CMAData } from '@/types/domain/movements';

import type { ControllerConfirmDescriptor } from '@/shared/contracts/controllers/confirmDescriptor';
import {
  type ControllerResult,
  failWithCode,
  ok,
} from '@/features/census/controllers/controllerResult';

export const CMA_INTERVENTION_TYPES = [
  'Cirugía Mayor Ambulatoria',
  'Procedimiento Médico Ambulatorio',
] as const;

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
