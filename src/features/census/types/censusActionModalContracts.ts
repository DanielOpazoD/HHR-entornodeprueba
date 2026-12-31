import type {
  DischargeStatus,
  EvacuationMethodSelection,
  ReceivingCenterSelection,
} from '@/constants/clinicalMovementConstants';
import type {
  DischargeModalConfirmPayload,
  DischargeTarget,
  TransferModalConfirmPayload,
} from '@/types/movements';

export type TransferUpdateField =
  | 'evacuationMethod'
  | 'evacuationMethodOther'
  | 'receivingCenter'
  | 'receivingCenterOther'
  | 'transferEscort'
  | 'diagnosis';

export interface MoveCopyModalProps {
  isOpen: boolean;
  type: 'move' | 'copy' | null;
  sourceBedId: string | null;
  targetBedId: string | null;
  onClose: () => void;
  onSetTarget: (id: string) => void;
  onConfirm: (targetDate?: string) => void;
}

export interface DischargeModalProps {
  isOpen: boolean;
  isEditing: boolean;
  status: DischargeStatus;
  recordDate?: string;
  hasClinicalCrib?: boolean;
  clinicalCribName?: string;
  clinicalCribStatus?: DischargeStatus;
  onClinicalCribStatusChange?: (s: DischargeStatus) => void;
  dischargeTarget?: DischargeTarget;
  onDischargeTargetChange?: (target: DischargeTarget) => void;
  initialType?: string;
  initialOtherDetails?: string;
  initialTime?: string;
  initialMovementDate?: string;
  diagnosis?: string;
  onStatusChange: (s: DischargeStatus) => void;
  onClose: () => void;
  onConfirm: (data: DischargeModalConfirmPayload) => void;
}

export interface TransferModalProps {
  bedId?: string;
  isOpen: boolean;
  isEditing: boolean;
  recordDate?: string;
  evacuationMethod: EvacuationMethodSelection;
  evacuationMethodOther: string;
  receivingCenter: ReceivingCenterSelection;
  receivingCenterOther: string;
  transferEscort: string;
  initialTime?: string;
  initialMovementDate?: string;
  diagnosis?: string;
  hasClinicalCrib?: boolean;
  clinicalCribName?: string;
  onUpdate: (field: TransferUpdateField, value: string) => void;
  onClose: () => void;
  onConfirm: (data: TransferModalConfirmPayload) => void;
}
