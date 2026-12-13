import { useMemo } from 'react';
import { useStaffContext } from '@/context/StaffContext';
import { useDailyRecordMeta } from '@/context/DailyRecordContext';
import { useCensusActions } from '@/features/census/context/censusActionContexts';
import { useCensusModalBindings } from '@/features/census/hooks/useCensusModalBindings';
import { useCensusModalsHandlers } from '@/features/census/hooks/useCensusModalsHandlers';
import type {
  DischargeModalProps,
  MoveCopyModalProps,
  TransferModalProps,
} from '@/features/census/types/censusActionModalContracts';

export interface CensusActionModalPropsModel {
  moveCopyProps: MoveCopyModalProps;
  dischargeProps: DischargeModalProps;
  transferProps: TransferModalProps;
}

export const useCensusModalsModel = () => {
  const staffContext = useStaffContext();
  const meta = useDailyRecordMeta();
  const {
    actionState,
    setActionState,
    dischargeState,
    setDischargeState,
    transferState,
    setTransferState,
    executeMoveOrCopy,
    executeDischarge,
    executeTransfer,
  } = useCensusActions();

  const modalBindings = useCensusModalBindings({ actionState, dischargeState, transferState });
  const modalHandlers = useCensusModalsHandlers({
    setActionState,
    setDischargeState,
    setTransferState,
  });
  const recordDate = meta?.date || '';
  const actionModalProps = useMemo<CensusActionModalPropsModel>(
    () => ({
      moveCopyProps: {
        ...modalBindings.moveCopy,
        onClose: modalHandlers.closeMoveCopy,
        onSetTarget: modalHandlers.setMoveCopyTarget,
        onConfirm: executeMoveOrCopy,
      },
      dischargeProps: {
        ...modalBindings.discharge,
        onClinicalCribStatusChange: modalHandlers.updateDischargeClinicalCribStatus,
        onStatusChange: modalHandlers.updateDischargeStatus,
        onDischargeTargetChange: modalHandlers.updateDischargeTarget,
        recordDate,
        onClose: modalHandlers.closeDischarge,
        onConfirm: executeDischarge,
      },
      transferProps: {
        ...modalBindings.transfer,
        recordDate,
        onUpdate: modalHandlers.updateTransfer,
        onClose: modalHandlers.closeTransfer,
        onConfirm: executeTransfer,
      },
    }),
    [executeDischarge, executeMoveOrCopy, executeTransfer, modalBindings, modalHandlers, recordDate]
  );

  return {
    staffContext,
    actionModalProps,
  };
};
