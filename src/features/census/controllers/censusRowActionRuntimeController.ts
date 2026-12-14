import type { PatientData } from '@/types/domain/patient';

import type { StabilityRules } from '@/hooks/useStabilityRules';
import type { PatientRowAction } from '@/features/census/types/patientRowActionTypes';
import {
  type RowActionErrorCode,
  resolveRowActionCommand,
} from '@/features/census/controllers/censusRowActionController';
import {
  type ControllerResult,
  failWithCode,
  ok,
} from '@/features/census/controllers/controllerResult';
import type {
  RowActionRuntimeActions,
  RowActionRuntimeConfirm,
} from '@/features/census/types/censusRowActionRuntimeTypes';
import {
  buildConfirmedAssociatedCribIdentity,
  buildConfirmedBedOccupantIdentity,
} from '@/hooks/controllers/intentionalBedClearController';

interface ExecuteRowActionParams {
  action: PatientRowAction;
  bedId: string;
  patient: PatientData;
  stabilityRules: StabilityRules;
  actions: RowActionRuntimeActions;
  confirm: RowActionRuntimeConfirm;
  confirmedLastUpdated?: string;
}

export const executeRowActionController = async ({
  action,
  bedId,
  patient,
  stabilityRules,
  actions,
  confirm,
  confirmedLastUpdated,
}: ExecuteRowActionParams): Promise<ControllerResult<{ applied: boolean }, RowActionErrorCode>> => {
  const resolution = resolveRowActionCommand({ action, bedId, patient, stabilityRules });
  if (!resolution.ok) {
    return resolution;
  }

  const command = resolution.value;
  if ('confirm' in command && !(await confirm(command.confirm))) {
    return ok({ applied: false });
  }

  switch (command.kind) {
    case 'confirmClear': {
      const confirmedAssociatedCrib = patient.clinicalCrib
        ? buildConfirmedAssociatedCribIdentity(patient.clinicalCrib)
        : null;
      if (confirmedAssociatedCrib?.presenceOnly && !confirmedLastUpdated) {
        return failWithCode(
          'PERSISTENCE_FAILED',
          'No fue posible confirmar la versión de la cuna asociada. Recargue el censo antes de limpiar la cama.'
        );
      }
      const persisted = await actions.clearPatient(
        command.bedId,
        confirmedLastUpdated,
        buildConfirmedBedOccupantIdentity(patient),
        confirmedAssociatedCrib
      );
      if (!persisted) {
        return failWithCode(
          'PERSISTENCE_FAILED',
          'No fue posible confirmar la limpieza de la cama. Los datos vigentes se conservaron.'
        );
      }
      return ok({ applied: true });
    }
    case 'confirmInvalid': {
      // Mark first: once the bed is empty, only the mark keeps the sync from admitting it again.
      try {
        await actions.markInvalidEpisode({
          clinicalEpisodeId: command.clinicalEpisodeId,
          bedId: command.bedId,
        });
      } catch {
        return failWithCode(
          'PERSISTENCE_FAILED',
          'No se pudo registrar al paciente como no válido. No se eliminó nada; revisa la conexión y reintenta.'
        );
      }
      const cleared = await actions.clearPatient(
        command.bedId,
        confirmedLastUpdated,
        buildConfirmedBedOccupantIdentity(patient),
        null
      );
      if (!cleared) {
        return failWithCode(
          'PERSISTENCE_FAILED',
          'El paciente quedó marcado como no válido, pero no se pudo limpiar la cama. Usa «Limpiar» para terminar.'
        );
      }
      const previousDay = await actions.cleanInvalidEpisodePreviousDay(command.clinicalEpisodeId);
      if (previousDay) {
        return failWithCode('PREVIOUS_DAY_PENDING', previousDay);
      }
      return ok({ applied: true });
    }
    case 'setMovement':
      actions.setMovement(command.nextActionState);
      return ok({ applied: true });
    case 'openDischarge':
      actions.openDischarge(command.dischargePatch);
      return ok({ applied: true });
    case 'openTransfer':
      actions.openTransfer(command.transferPatch);
      return ok({ applied: true });
    case 'confirmCma':
      actions.addCMA(command.cmaData);
      return ok({ applied: true });
  }
};
