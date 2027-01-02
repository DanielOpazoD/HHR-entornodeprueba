import {
  EVACUATION_METHOD_AEROCARDAL,
  RECEIVING_CENTER_EXTRASYSTEM,
  RECEIVING_CENTER_OTHER,
  normalizeEvacuationMethod,
  normalizeReceivingCenter,
  type DischargeStatus,
} from '@/constants/clinicalMovementConstants';
import type { ActionState, DischargeState, TransferState } from '@/domain/censusActionContracts';
import type { DischargeTarget } from '@/types/movements';
import { createInitialActionState } from '@/domain/censusActionContracts';

export type TransferStateFieldUpdate =
  | 'evacuationMethod'
  | 'evacuationMethodOther'
  | 'receivingCenter'
  | 'receivingCenterOther'
  | 'transferEscort'
  | 'diagnosis';

export const applyTransferStateUpdate = (
  previousState: TransferState,
  field: TransferStateFieldUpdate,
  value: string
): TransferState => {
  switch (field) {
    case 'evacuationMethod':
      return {
        ...previousState,
        evacuationMethod: value === '' ? '' : normalizeEvacuationMethod(value),
        transferEscort: value === EVACUATION_METHOD_AEROCARDAL ? '' : previousState.transferEscort,
      };
    case 'receivingCenter': {
      const nextCenter = value === '' ? '' : normalizeReceivingCenter(value);
      return {
        ...previousState,
        receivingCenter: nextCenter,
        receivingCenterOther:
          nextCenter === RECEIVING_CENTER_OTHER || nextCenter === RECEIVING_CENTER_EXTRASYSTEM
            ? previousState.receivingCenterOther
            : '',
      };
    }
    case 'evacuationMethodOther':
      return { ...previousState, evacuationMethodOther: value };
    case 'receivingCenterOther':
      return { ...previousState, receivingCenterOther: value };
    case 'transferEscort':
      return { ...previousState, transferEscort: value };
    case 'diagnosis':
      return { ...previousState, diagnosis: value };
  }
};

export const closeMoveCopyModalState = (): ActionState => createInitialActionState();

export const patchMoveCopyTargetBed = (
  previousState: ActionState,
  targetBedId: string
): ActionState => ({
  ...previousState,
  targetBedId,
});

export const applyDischargePatch = (
  previousState: DischargeState,
  patch: Partial<DischargeState>
): DischargeState => ({
  ...previousState,
  ...patch,
});

export const closeDischargeModalState = (previousState: DischargeState): DischargeState =>
  applyDischargePatch(previousState, { isOpen: false });

export const patchDischargeStatus = (
  previousState: DischargeState,
  status: DischargeStatus
): DischargeState => ({
  ...previousState,
  status,
});

export const patchDischargeClinicalCribStatus = (
  previousState: DischargeState,
  clinicalCribStatus: DischargeStatus
): DischargeState => ({
  ...previousState,
  clinicalCribStatus,
});

export const patchDischargeTarget = (
  previousState: DischargeState,
  dischargeTarget: DischargeTarget
): DischargeState => ({
  ...previousState,
  dischargeTarget,
});

export const applyTransferPatch = (
  previousState: TransferState,
  patch: Partial<TransferState>
): TransferState => ({
  ...previousState,
  ...patch,
});

export const closeTransferModalState = (previousState: TransferState): TransferState =>
  applyTransferPatch(previousState, { isOpen: false });

export const patchTransferField = (
  previousState: TransferState,
  field: TransferStateFieldUpdate,
  value: string
): TransferState => applyTransferStateUpdate(previousState, field, value);
