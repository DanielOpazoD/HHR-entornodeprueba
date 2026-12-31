import type {
  DischargeData,
  IeehData,
  TransferData,
  TransferPaperworkDraft,
} from '@/types/domain/movements';

export type DischargeTarget = 'mother' | 'baby' | 'both';

export type MovementStatus = DischargeData['status'];

export interface DischargeUpdateCommandPayload {
  status: MovementStatus;
  type?: string;
  typeOther?: string;
  time: string;
  movementDate?: string;
  diagnosis?: string;
}

export interface DischargeAddCommandPayload extends DischargeUpdateCommandPayload {
  cribStatus?: MovementStatus;
  dischargeTarget?: DischargeTarget;
}

export interface TransferCommandPayload {
  evacuationMethod: string;
  evacuationMethodOther?: string;
  receivingCenter: string;
  receivingCenterOther: string;
  transferEscort: string;
  time: string;
  movementDate?: string;
  diagnosis?: string;
  paperwork?: TransferData['paperwork'];
}

export interface PreparedTransferPaperwork {
  subject: string;
  hospitalId: string;
  draft: TransferPaperworkDraft;
}

export type AddDischargeAction = (
  bedId: string,
  payload: DischargeAddCommandPayload
) => void | Promise<boolean>;

export type UpdateDischargeAction = (
  id: string,
  status: MovementStatus,
  dischargeType?: string,
  dischargeTypeOther?: string,
  time?: string,
  movementDate?: string,
  ieehData?: IeehData,
  diagnosis?: string
) => void | Promise<boolean>;

export type DeleteDischargeAction = (id: string) => void | Promise<boolean>;
export type UndoDischargeAction = (id: string) => void | Promise<boolean>;
export type ConvertDischargeToCmaAction = (id: string) => void;
export type ConvertDischargeToTransferAction = (id: string) => void;

export type AddTransferAction = (
  bedId: string,
  payload: TransferCommandPayload
) => void | Promise<boolean>;

export type UpdateTransferAction = (
  id: string,
  updates: Partial<TransferData>,
  paperworkPrecondition?: { packId: string; revision?: string }
) => void | Promise<boolean>;
export type DeleteTransferAction = (id: string) => void | Promise<boolean>;
export type UndoTransferAction = (id: string) => void | Promise<boolean>;
export type ConvertTransferToHomeDischargeAction = (id: string) => void;
export type ConvertTransferToCmaAction = (id: string) => void;

export interface DischargeMovementActions {
  addDischarge: AddDischargeAction;
  updateDischarge: UpdateDischargeAction;
  deleteDischarge: DeleteDischargeAction;
  undoDischarge: UndoDischargeAction;
  convertDischargeToCma: ConvertDischargeToCmaAction;
  convertDischargeToTransfer: ConvertDischargeToTransferAction;
}

export interface TransferMovementActions {
  addTransfer: AddTransferAction;
  updateTransfer: UpdateTransferAction;
  deleteTransfer: DeleteTransferAction;
  undoTransfer: UndoTransferAction;
  convertTransferToHomeDischarge: ConvertTransferToHomeDischargeAction;
  convertTransferToCma: ConvertTransferToCmaAction;
}

export type PatientMovementActions = DischargeMovementActions & TransferMovementActions;

export interface MovementDateTimeCommandPayload {
  time: string;
  movementDate?: string;
}

export interface DischargeModalConfirmPayload extends MovementDateTimeCommandPayload {
  status: MovementStatus;
  type?: string;
  typeOther?: string;
  dischargeTarget?: DischargeTarget;
  diagnosis?: string;
}

export interface TransferModalConfirmPayload extends MovementDateTimeCommandPayload {
  diagnosis?: string;
  preparedPaperwork?: PreparedTransferPaperwork;
}
