import { useCallback, useMemo } from 'react';
import type {
  CensusActionCommandsContextType,
  CensusActionStateContextType,
} from '../types/censusActionContextTypes';
import type { CensusActionNotification } from '@/features/census/controllers/censusActionNotificationController';
import type { CensusActionRuntimeRefs } from '@/features/census/hooks/useCensusActionRuntimeRefs';
import { useCensusDischargeCommand } from '@/features/census/hooks/useCensusDischargeCommand';
import { useCensusMoveOrCopyCommand } from '@/features/census/hooks/useCensusMoveOrCopyCommand';
import { useCensusRowActionCommand } from '@/features/census/hooks/useCensusRowActionCommand';
import { useCensusTransferCommand } from '@/features/census/hooks/useCensusTransferCommand';

interface UseCensusActionCommandsControllerParams
  extends
    CensusActionRuntimeRefs,
    Pick<
      CensusActionStateContextType,
      'setActionState' | 'setDischargeState' | 'setTransferState'
    > {
  getCurrentTime: () => string;
}

export const useCensusActionCommandsController = (
  params: UseCensusActionCommandsControllerParams
): Omit<CensusActionCommandsContextType, 'handleEditDischarge' | 'handleEditTransfer'> => {
  const { notifyErrorRef } = params;
  const notifyError = useCallback(
    ({ title, message }: CensusActionNotification) => {
      notifyErrorRef.current(title, message);
    },
    [notifyErrorRef]
  );

  const commands = { ...params, notifyError };
  const handleRowAction = useCensusRowActionCommand(commands);
  const executeMoveOrCopy = useCensusMoveOrCopyCommand(commands);
  const executeDischarge = useCensusDischargeCommand(commands);
  const executeTransfer = useCensusTransferCommand(commands);

  return useMemo(
    () => ({
      executeMoveOrCopy,
      executeDischarge,
      executeTransfer,
      handleRowAction,
    }),
    [executeDischarge, executeMoveOrCopy, executeTransfer, handleRowAction]
  );
};
