import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { ActionState } from '@/domain/censusActionContracts';
import { createInitialActionState } from '@/domain/censusActionContracts';
import {
  resolveDischargeCommand,
  type ResolveDischargeParams,
} from '@/features/census/controllers/censusDischargeCommandController';
import { resolveMoveOrCopyCommand } from '@/features/census/controllers/censusMoveOrCopyCommandController';
import {
  resolveTransferCommand,
  type ResolveTransferParams,
} from '@/features/census/controllers/censusTransferCommandController';
import { failWithCode, ok } from '@/features/census/controllers/controllerResult';
import type {
  DischargeRuntimeActions,
  MoveOrCopyRuntimeActions,
  MoveOrCopyRuntimeResult,
  TransferRuntimeActions,
} from '@/features/census/domain/movements/contracts';

interface ExecuteMoveOrCopyParams {
  actionState: ActionState;
  record: DailyRecord | null;
  targetDate?: string;
  actions: MoveOrCopyRuntimeActions;
}

export const executeMoveOrCopyController = async ({
  actionState,
  record,
  targetDate,
  actions,
}: ExecuteMoveOrCopyParams): Promise<MoveOrCopyRuntimeResult> => {
  const resolution = resolveMoveOrCopyCommand({ actionState, record, targetDate });
  if (!resolution.ok) {
    return resolution;
  }

  const command = resolution.value;
  if (command.kind === 'copyToDate') {
    try {
      await actions.copyPatientToDate(command.sourceBedId, command.targetDate, command.targetBedId);
    } catch {
      return failWithCode(
        'COPY_TO_DATE_FAILED',
        'No se pudo copiar el paciente a la fecha seleccionada.'
      );
    }
  } else {
    actions.moveOrCopyPatient(command.movementType, command.sourceBedId, command.targetBedId);
  }

  return ok({
    nextActionState: createInitialActionState(),
  });
};

export const executeDischargeController = async (
  input: ResolveDischargeParams & { actions: DischargeRuntimeActions }
) => {
  const result = resolveDischargeCommand(input);
  if (!result.ok) return result;

  const command = result.value;
  let persisted: boolean | void;
  if (command.kind === 'addDischarge') {
    persisted = await input.actions.addDischarge(command.bedId, command.payload);
  } else {
    const { status, type, typeOther, time, movementDate, diagnosis } = command.payload;
    persisted = await input.actions.updateDischarge(
      command.id,
      status,
      type,
      typeOther,
      time,
      movementDate,
      undefined,
      diagnosis
    );
  }
  if (persisted === false) {
    return failWithCode(
      'PERSISTENCE_FAILED',
      'No se pudo guardar el alta. Revisa los datos e intenta nuevamente.'
    );
  }
  return result;
};

export const executeTransferController = async (
  input: ResolveTransferParams & { actions: TransferRuntimeActions }
) => {
  const result = resolveTransferCommand(input);
  if (!result.ok) return result;

  const command = result.value;
  const persisted =
    command.kind === 'addTransfer'
      ? await input.actions.addTransfer(command.bedId, command.payload)
      : await input.actions.updateTransfer(command.id, command.payload);
  if (persisted === false) {
    return failWithCode(
      'PERSISTENCE_FAILED',
      'No se pudo guardar el traslado. Revisa los datos e intenta nuevamente.'
    );
  }
  return result;
};
