import {
  EVACUATION_METHOD_AEROCARDAL,
  RECEIVING_CENTER_EXTRASYSTEM,
  RECEIVING_CENTER_OTHER,
  normalizeEvacuationMethod,
  normalizeReceivingCenter,
} from '@/constants/clinicalMovementConstants';
import type { TransferState } from '@/domain/censusActionContracts';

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
