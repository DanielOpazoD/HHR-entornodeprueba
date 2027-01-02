import { EVACUATION_METHOD_OTHER } from '@/constants/clinicalMovementConstants';
import { CensusManager } from '@/domain/CensusManager';
import { StabilityRules } from '@/hooks/useStabilityRules';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { ActionState, DischargeState, TransferState } from '@/domain/censusActionContracts';
import { createInitialActionState } from '@/domain/censusActionContracts';
import {
  normalizeOptionalText,
  resolveMovementFields,
  validateDischargeExecutionInput,
  validateTransferExecutionInput,
} from '@/features/census/domain/censusActionValidation';
import { fail, failWithCode, ok } from '@/features/census/controllers/controllerResult';
import type {
  CensusActionCommandResult,
  DischargeCommand,
  DischargeExecutionInput,
  DischargeRuntimeActions,
  MoveOrCopyCommand,
  MoveOrCopyRuntimeActions,
  MoveOrCopyRuntimeResult,
  TransferCommand,
  TransferExecutionInput,
  TransferRuntimeActions,
} from '@/features/census/domain/movements/contracts';

interface ResolveMoveOrCopyParams {
  actionState: ActionState;
  record: DailyRecord | null;
  targetDate?: string;
}

export interface ResolveDischargeParams {
  dischargeState: DischargeState;
  data?: DischargeExecutionInput;
  stabilityRules: StabilityRules;
  nowTime: string;
}

export interface ResolveTransferParams {
  transferState: TransferState;
  data?: TransferExecutionInput;
  stabilityRules: StabilityRules;
  nowTime: string;
}

export const resolveMoveOrCopyCommand = ({
  actionState,
  record,
  targetDate,
}: ResolveMoveOrCopyParams): CensusActionCommandResult<MoveOrCopyCommand> => {
  if (!record) {
    return failWithCode(
      'RECORD_NOT_AVAILABLE',
      'No hay un registro activo para ejecutar el movimiento.'
    );
  }

  if (!actionState.type) {
    return failWithCode(
      'ACTION_TYPE_NOT_SELECTED',
      'Debe seleccionar mover o copiar antes de continuar.'
    );
  }

  if (!actionState.sourceBedId || !actionState.targetBedId) {
    return failWithCode('BED_REFERENCE_MISSING', 'Cama de origen o destino no especificada.');
  }

  const validation = CensusManager.validateMovement(actionState, record);
  if (!validation.isValid) {
    return failWithCode('MOVEMENT_VALIDATION_FAILED', validation.error || 'Movimiento inválido.');
  }

  if (actionState.type === 'copy' && targetDate) {
    return ok({
      kind: 'copyToDate',
      sourceBedId: actionState.sourceBedId,
      targetBedId: actionState.targetBedId,
      targetDate,
    });
  }

  return ok({
    kind: 'moveOrCopy',
    movementType: actionState.type,
    sourceBedId: actionState.sourceBedId,
    targetBedId: actionState.targetBedId,
  });
};

export const resolveDischargeCommand = ({
  dischargeState,
  data,
  stabilityRules,
  nowTime,
}: ResolveDischargeParams): CensusActionCommandResult<DischargeCommand> => {
  if (!stabilityRules.canPerformActions && !dischargeState.recordId) {
    return failWithCode('ACTIONS_LOCKED', stabilityRules.lockReason || 'Acción bloqueada.');
  }

  const payload = {
    status: data?.status || dischargeState.status,
    type: normalizeOptionalText(data?.type) || normalizeOptionalText(dischargeState.type),
    typeOther:
      normalizeOptionalText(data?.typeOther) || normalizeOptionalText(dischargeState.typeOther),
    ...resolveMovementFields(dischargeState, data, nowTime),
  };
  const [firstError] = validateDischargeExecutionInput(payload);
  if (firstError) return fail(firstError);

  if (dischargeState.recordId) {
    return ok({ kind: 'updateDischarge', id: dischargeState.recordId, payload });
  }

  if (!dischargeState.bedId) {
    return failWithCode('DISCHARGE_TARGET_MISSING', 'No hay cama objetivo para registrar el alta.');
  }

  return ok({
    kind: 'addDischarge',
    bedId: dischargeState.bedId,
    payload: {
      ...payload,
      cribStatus: dischargeState.clinicalCribStatus,
      dischargeTarget: data?.dischargeTarget || dischargeState.dischargeTarget,
    },
  });
};

export const resolveTransferCommand = ({
  transferState,
  data,
  stabilityRules,
  nowTime,
}: ResolveTransferParams): CensusActionCommandResult<TransferCommand> => {
  if (!stabilityRules.canPerformActions && !transferState.recordId) {
    return failWithCode('ACTIONS_LOCKED', stabilityRules.lockReason || 'Acción bloqueada.');
  }

  const evacuationMethodOther =
    transferState.evacuationMethod === EVACUATION_METHOD_OTHER
      ? normalizeOptionalText(transferState.evacuationMethodOther) || ''
      : '';
  const payload = {
    evacuationMethod: transferState.evacuationMethod,
    ...(evacuationMethodOther || transferState.recordId ? { evacuationMethodOther } : {}),
    receivingCenter: transferState.receivingCenter,
    receivingCenterOther: normalizeOptionalText(transferState.receivingCenterOther) || '',
    transferEscort: normalizeOptionalText(transferState.transferEscort) || '',
    ...resolveMovementFields(transferState, data, nowTime),
  };
  const [firstError] = validateTransferExecutionInput({
    ...payload,
    evacuationMethod: transferState.evacuationMethod,
    receivingCenter: transferState.receivingCenter,
    evacuationMethodOther: transferState.evacuationMethodOther,
  });
  if (firstError) return fail(firstError);

  if (transferState.recordId) {
    return ok({ kind: 'updateTransfer', id: transferState.recordId, payload });
  }

  if (!transferState.bedId) {
    return failWithCode(
      'TRANSFER_TARGET_MISSING',
      'No hay cama objetivo para registrar el traslado.'
    );
  }

  return ok({
    kind: 'addTransfer',
    bedId: transferState.bedId,
    payload: data?.preparedPaperwork
      ? {
          ...payload,
          paperwork: { [data.preparedPaperwork.hospitalId]: data.preparedPaperwork.draft },
        }
      : payload,
  });
};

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
