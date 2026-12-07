import { useMemo } from 'react';
import type { ActionState, DischargeState, TransferState } from '@/domain/censusActionContracts';

export interface MoveCopyModalBinding {
  isOpen: boolean;
  type: 'move' | 'copy';
  sourceBedId: string;
  targetBedId: string;
}

export interface DischargeModalBinding {
  isOpen: boolean;
  isEditing: boolean;
  status: DischargeState['status'];
  hasClinicalCrib: boolean;
  clinicalCribName?: string;
  clinicalCribStatus?: DischargeState['clinicalCribStatus'];
  dischargeTarget?: DischargeState['dischargeTarget'];
  initialType?: string;
  initialOtherDetails?: string;
  initialTime?: string;
  initialMovementDate?: string;
  diagnosis?: string;
}

export interface TransferModalBinding {
  bedId?: string;
  isOpen: boolean;
  isEditing: boolean;
  evacuationMethod: TransferState['evacuationMethod'];
  evacuationMethodOther: string;
  receivingCenter: TransferState['receivingCenter'];
  receivingCenterOther: string;
  transferEscort: TransferState['transferEscort'];
  hasClinicalCrib: boolean;
  clinicalCribName?: string;
  initialTime?: string;
  initialMovementDate?: string;
  diagnosis?: string;
}

export interface CensusModalBindingsModel {
  moveCopy: MoveCopyModalBinding;
  discharge: DischargeModalBinding;
  transfer: TransferModalBinding;
}

interface UseCensusModalBindingsParams {
  actionState: ActionState;
  dischargeState: DischargeState;
  transferState: TransferState;
}

export const useCensusModalBindings = ({
  actionState,
  dischargeState,
  transferState,
}: UseCensusModalBindingsParams): CensusModalBindingsModel =>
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
