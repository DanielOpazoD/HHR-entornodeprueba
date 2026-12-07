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
        isOpen: modalBindings.moveCopy.isOpen,
        type: modalBindings.moveCopy.type,
        sourceBedId: modalBindings.moveCopy.sourceBedId,
        targetBedId: modalBindings.moveCopy.targetBedId,
        onClose: modalHandlers.closeMoveCopy,
        onSetTarget: modalHandlers.setMoveCopyTarget,
        onConfirm: executeMoveOrCopy,
      },
      dischargeProps: {
        isOpen: modalBindings.discharge.isOpen,
        isEditing: modalBindings.discharge.isEditing,
        status: modalBindings.discharge.status,
        hasClinicalCrib: modalBindings.discharge.hasClinicalCrib,
        clinicalCribName: modalBindings.discharge.clinicalCribName,
        clinicalCribStatus: modalBindings.discharge.clinicalCribStatus,
        onClinicalCribStatusChange: modalHandlers.updateDischargeClinicalCribStatus,
        onStatusChange: modalHandlers.updateDischargeStatus,
        dischargeTarget: modalBindings.discharge.dischargeTarget,
        onDischargeTargetChange: modalHandlers.updateDischargeTarget,
        initialType: modalBindings.discharge.initialType,
        initialOtherDetails: modalBindings.discharge.initialOtherDetails,
        initialTime: modalBindings.discharge.initialTime,
        initialMovementDate: modalBindings.discharge.initialMovementDate,
        diagnosis: modalBindings.discharge.diagnosis,
        recordDate,
        onClose: modalHandlers.closeDischarge,
        onConfirm: executeDischarge,
      },
      transferProps: {
        bedId: modalBindings.transfer.bedId,
        isOpen: modalBindings.transfer.isOpen,
        isEditing: modalBindings.transfer.isEditing,
        evacuationMethod: modalBindings.transfer.evacuationMethod,
        evacuationMethodOther: modalBindings.transfer.evacuationMethodOther,
        receivingCenter: modalBindings.transfer.receivingCenter,
        receivingCenterOther: modalBindings.transfer.receivingCenterOther,
        transferEscort: modalBindings.transfer.transferEscort,
        hasClinicalCrib: modalBindings.transfer.hasClinicalCrib,
        clinicalCribName: modalBindings.transfer.clinicalCribName,
        initialTime: modalBindings.transfer.initialTime,
        initialMovementDate: modalBindings.transfer.initialMovementDate,
        diagnosis: modalBindings.transfer.diagnosis,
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
