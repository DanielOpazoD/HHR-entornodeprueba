import { StabilityRules } from '@/hooks/useStabilityRules';
import type { DischargeState } from '@/domain/censusActionContracts';
import {
  normalizeOptionalText,
  resolveMovementFields,
  validateDischargeExecutionInput,
} from '@/features/census/validation/censusActionValidation';
import { fail, failWithCode, ok } from '@/features/census/controllers/controllerResult';
import type {
  CensusActionCommandResult,
  DischargeCommand,
  DischargeExecutionInput,
} from '@/features/census/domain/movements/contracts';

export interface ResolveDischargeParams {
  dischargeState: DischargeState;
  data?: DischargeExecutionInput;
  stabilityRules: StabilityRules;
  nowTime: string;
}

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
