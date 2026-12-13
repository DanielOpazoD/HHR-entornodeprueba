import { useMemo } from 'react';
import type { ActionState, DischargeState, TransferState } from '@/domain/censusActionContracts';

interface UseCensusModalBindingsParams {
  actionState: ActionState;
  dischargeState: DischargeState;
  transferState: TransferState;
}

export const useCensusModalBindings = ({
  actionState,
  dischargeState,
  transferState,
}: UseCensusModalBindingsParams) =>
  useMemo(
    () => ({
      moveCopy: {
        isOpen: actionState.type !== null,
        type: actionState.type || 'move',
        sourceBedId: actionState.sourceBedId || '',
        targetBedId: actionState.targetBedId || '',
      },
      discharge: {
        isOpen: dischargeState.isOpen,
        isEditing: !!dischargeState.recordId,
        status: dischargeState.status,
        hasClinicalCrib: !!dischargeState.hasClinicalCrib,
        clinicalCribName: dischargeState.clinicalCribName,
        clinicalCribStatus: dischargeState.clinicalCribStatus,
        dischargeTarget: dischargeState.dischargeTarget,
        initialType: dischargeState.type,
        initialOtherDetails: dischargeState.typeOther,
        initialTime: dischargeState.time,
        initialMovementDate: dischargeState.movementDate,
        diagnosis: dischargeState.diagnosis,
      },
      transfer: {
        bedId: transferState.bedId || undefined,
        isOpen: transferState.isOpen,
        isEditing: !!transferState.recordId,
        evacuationMethod: transferState.evacuationMethod,
        evacuationMethodOther: transferState.evacuationMethodOther || '',
        receivingCenter: transferState.receivingCenter,
        receivingCenterOther: transferState.receivingCenterOther,
        transferEscort: transferState.transferEscort,
        hasClinicalCrib: !!transferState.hasClinicalCrib,
        clinicalCribName: transferState.clinicalCribName,
        initialTime: transferState.time,
        initialMovementDate: transferState.movementDate,
        diagnosis: transferState.diagnosis,
      },
    }),
    [actionState, dischargeState, transferState]
  );
