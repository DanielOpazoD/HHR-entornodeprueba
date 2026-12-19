import type { ActionState, MovementFields } from '@/domain/censusActionContracts';
import type {
  CensusActionValidationError,
  CensusActionValidationErrorCode,
} from '@/features/census/validation/censusActionValidation';
import type {
  DischargeAddCommandPayload,
  DischargeMovementActions,
  DischargeTarget,
  DischargeUpdateCommandPayload,
  MovementStatus,
  PreparedTransferPaperwork,
  TransferCommandPayload,
  TransferMovementActions,
} from '@/types/movements';

export interface DischargeExecutionInput extends MovementFields {
  status: MovementStatus;
  type?: string;
  typeOther?: string;
  dischargeTarget?: DischargeTarget;
}

export interface TransferExecutionInput extends MovementFields {
  preparedPaperwork?: PreparedTransferPaperwork;
}

export type DischargeCommand =
  | {
      kind: 'updateDischarge';
      id: string;
      payload: DischargeUpdateCommandPayload;
    }
  | {
      kind: 'addDischarge';
      bedId: string;
      payload: DischargeAddCommandPayload;
    };

export type TransferCommand =
  | {
      kind: 'updateTransfer';
      id: string;
      payload: TransferCommandPayload;
    }
  | {
      kind: 'addTransfer';
      bedId: string;
      payload: TransferCommandPayload;
    };

export type MoveOrCopyCommand =
  | { kind: 'copyToDate'; sourceBedId: string; targetBedId: string; targetDate: string }
  | { kind: 'moveOrCopy'; movementType: 'move' | 'copy'; sourceBedId: string; targetBedId: string };

export type CensusActionErrorCode =
  | 'RECORD_NOT_AVAILABLE'
  | 'ACTION_TYPE_NOT_SELECTED'
  | 'BED_REFERENCE_MISSING'
  | 'MOVEMENT_VALIDATION_FAILED'
  | 'ACTIONS_LOCKED'
  | 'DISCHARGE_TARGET_MISSING'
  | 'TRANSFER_TARGET_MISSING'
  | 'PERSISTENCE_FAILED'
  | CensusActionValidationErrorCode;

export type MoveOrCopyRuntimeErrorCode = CensusActionErrorCode | 'COPY_TO_DATE_FAILED';

export interface CensusActionError {
  code: CensusActionErrorCode;
  message: string;
  field?: CensusActionValidationError['field'];
}

export interface MoveOrCopyRuntimeError {
  code: MoveOrCopyRuntimeErrorCode;
  message: string;
  field?: CensusActionValidationError['field'];
}

export type CensusActionCommandResult<TValue, TError = CensusActionError> =
  { ok: true; value: TValue } | { ok: false; error: TError };

export type MoveOrCopyRuntimeResult = CensusActionCommandResult<
  { nextActionState: ActionState },
  MoveOrCopyRuntimeError
>;

export interface MoveOrCopyRuntimeActions {
  moveOrCopyPatient: (type: 'move' | 'copy', sourceBedId: string, targetBedId: string) => void;
  copyPatientToDate: (bedId: string, targetDate: string, targetBedId?: string) => Promise<void>;
}

export type DischargeRuntimeActions = Pick<
  DischargeMovementActions,
  'addDischarge' | 'updateDischarge'
>;

export type TransferRuntimeActions = Pick<
  TransferMovementActions,
  'addTransfer' | 'updateTransfer'
>;
