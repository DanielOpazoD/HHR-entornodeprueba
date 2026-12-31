import { EVACUATION_METHOD_OTHER } from '@/constants/clinicalMovementConstants';
import { StabilityRules } from '@/hooks/useStabilityRules';
import type { TransferState } from '@/domain/censusActionContracts';
import {
  normalizeOptionalText,
  resolveMovementFields,
  validateTransferExecutionInput,
} from '@/features/census/domain/censusActionValidation';
import { fail, failWithCode, ok } from '@/features/census/controllers/controllerResult';
import type {
  CensusActionCommandResult,
  TransferCommand,
  TransferExecutionInput,
} from '@/features/census/domain/movements/contracts';

export interface ResolveTransferParams {
  transferState: TransferState;
  data?: TransferExecutionInput;
  stabilityRules: StabilityRules;
  nowTime: string;
}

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
