import { useCallback, useState, useMemo } from 'react';
import type { DischargeData, TransferData } from '@/types/domain/movements';
import {
  DEFAULT_TRANSFER_ESCORT,
  normalizeEvacuationMethod,
  normalizeReceivingCenter,
} from '@/constants/clinicalMovementConstants';
import {
  createInitialActionState,
  createInitialDischargeState,
  createInitialTransferState,
  type DischargeState,
  type TransferState,
} from '@/domain/censusActionContracts';

export const buildDischargeEditState = (discharge: DischargeData): DischargeState => ({
  bedId: null,
  recordId: discharge.id,
  isOpen: true,
  status: discharge.status,
  type: discharge.dischargeType,
  typeOther: discharge.dischargeTypeOther,
  time: discharge.time,
  movementDate: discharge.movementDate,
  diagnosis: discharge.diagnosis,
});

export const buildTransferEditState = (transfer: TransferData): TransferState => ({
  bedId: null,
  recordId: transfer.id,
  isOpen: true,
  evacuationMethod: normalizeEvacuationMethod(transfer.evacuationMethod),
  evacuationMethodOther: '',
  receivingCenter: normalizeReceivingCenter(transfer.receivingCenter),
  receivingCenterOther: transfer.receivingCenterOther || '',
  transferEscort: transfer.transferEscort || DEFAULT_TRANSFER_ESCORT,
  time: transfer.time,
  movementDate: transfer.movementDate,
  diagnosis: transfer.diagnosis,
});

export const useCensusActionStateStore = () => {
  const [actionState, setActionState] = useState(createInitialActionState);
  const [dischargeState, setDischargeState] = useState(createInitialDischargeState);
  const [transferState, setTransferState] = useState(createInitialTransferState);

  const handleEditDischarge = useCallback((discharge: DischargeData) => {
    setDischargeState(buildDischargeEditState(discharge));
  }, []);

  const handleEditTransfer = useCallback((transfer: TransferData) => {
    setTransferState(buildTransferEditState(transfer));
  }, []);

  const stateValue = useMemo(
    () => ({
      actionState,
      setActionState,
      dischargeState,
      setDischargeState,
      transferState,
      setTransferState,
    }),
    [actionState, dischargeState, transferState]
  );

  return { stateValue, handleEditDischarge, handleEditTransfer };
};
