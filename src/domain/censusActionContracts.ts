import {
  DEFAULT_DISCHARGE_STATUS,
  DEFAULT_EVACUATION_METHOD,
  DEFAULT_RECEIVING_CENTER,
  DEFAULT_TRANSFER_ESCORT,
  DischargeStatus,
  EvacuationMethodSelection,
  ReceivingCenterSelection,
} from '@/constants/clinicalMovementConstants';
import type { DischargeTarget } from '@/types/movements';

export type ActionType = 'move' | 'copy' | null;

export interface ActionState {
  type: ActionType;
  sourceBedId: string | null;
  targetBedId: string | null;
}

export interface MovementFields {
  /** UI only. Revalidate the reviewed episode after the movement form has been filled. */
  reviewGuard?: () => boolean;
  time?: string;
  movementDate?: string;
  diagnosis?: string;
}

export interface DischargeState extends MovementFields {
  bedId: string | null;
  recordId?: string;
  isOpen: boolean;
  status: DischargeStatus;
  type?: string;
  typeOther?: string;
  hasClinicalCrib?: boolean;
  clinicalCribName?: string;
  clinicalCribStatus?: DischargeStatus;
  dischargeTarget?: DischargeTarget;
}

export interface TransferState extends MovementFields {
  bedId: string | null;
  recordId?: string;
  isOpen: boolean;
  evacuationMethod: EvacuationMethodSelection;
  evacuationMethodOther: string;
  receivingCenter: ReceivingCenterSelection;
  receivingCenterOther: string;
  transferEscort: string;
  hasClinicalCrib?: boolean;
  clinicalCribName?: string;
}

export const createInitialActionState = (): ActionState => ({
  type: null,
  sourceBedId: null,
  targetBedId: null,
});

export const createInitialDischargeState = (): DischargeState => ({
  bedId: null,
  isOpen: false,
  status: DEFAULT_DISCHARGE_STATUS,
});

export const createInitialTransferState = (): TransferState => ({
  bedId: null,
  isOpen: false,
  evacuationMethod: DEFAULT_EVACUATION_METHOD,
  evacuationMethodOther: '',
  receivingCenter: DEFAULT_RECEIVING_CENTER,
  receivingCenterOther: '',
  transferEscort: DEFAULT_TRANSFER_ESCORT,
});
