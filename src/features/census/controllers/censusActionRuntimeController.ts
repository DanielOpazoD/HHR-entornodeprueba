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

export const executeDischargeController = (
  input: ResolveDischargeParams & { actions: DischargeRuntimeActions }
) => {
  const result = resolveDischargeCommand(input);
  if (!result.ok) return result;

  const command = result.value;
  if (command.kind === 'addDischarge') {
    input.actions.addDischarge(command.bedId, command.payload);
  } else {
    const { status, type, typeOther, time, movementDate, diagnosis } = command.payload;
    input.actions.updateDischarge(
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
  return result;
};

export const executeTransferController = (
  input: ResolveTransferParams & { actions: TransferRuntimeActions }
) => {
  const result = resolveTransferCommand(input);
  if (!result.ok) return result;

  const command = result.value;
  if (command.kind === 'addTransfer') {
    input.actions.addTransfer(command.bedId, command.payload);
  } else {
    input.actions.updateTransfer(command.id, command.payload);
  }
  return result;
};
