import type { TransferData } from '@/types/domain/movements';
import { buildCensusMovementTableHeaders } from './censusMovementTableHeaders';
import type { CensusMovementActionDescriptor } from '@/features/census/types/censusMovementActionTypes';
import { buildMovementRowActions } from '@/features/census/controllers/censusMovementRowActionsController';
import {
  resolveAccreditedClinicalEpisodeId,
  type AccreditedEpisodeId,
} from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';

export const TRANSFERS_TABLE_HEADERS = buildCensusMovementTableHeaders(['Medio', 'Centro Destino']);

export const getTransferCenterLabel = (
  transfer: Pick<TransferData, 'receivingCenter' | 'receivingCenterOther'>
): string =>
  transfer.receivingCenter === 'Otro' || transfer.receivingCenter === 'Extrasistema'
    ? transfer.receivingCenterOther || ''
    : transfer.receivingCenter || '';

export const getTransferEscortLabel = (transfer: TransferData): string | null => {
  if (!transfer.transferEscort || transfer.evacuationMethod === 'Aerocardal') {
    return null;
  }

  return `Acompaña: ${transfer.transferEscort}`;
};

interface TransferRowActionHandlers {
  undoTransfer: (id: string) => void;
  viewClinicalDocuments?: (transfer: TransferData) => void;
  editTransfer: (transfer: TransferData) => void;
  deleteTransfer: (id: string) => void;
  convertTransferToHomeDischarge?: (id: string) => void;
  convertTransferToCma?: (id: string) => void;
  markTransferInvalid?: (transfer: TransferData, clinicalEpisodeId: AccreditedEpisodeId) => void;
}

export const buildTransferRowActions = (
  transfer: TransferData,
  handlers: TransferRowActionHandlers
): CensusMovementActionDescriptor[] => {
  const [undoAction, editAction, deleteAction] = buildMovementRowActions(transfer, {
    onUndo: handlers.undoTransfer,
    onEdit: handlers.editTransfer,
    onDelete: handlers.deleteTransfer,
  });
  const actions: CensusMovementActionDescriptor[] = [undoAction];
  if (handlers.viewClinicalDocuments) {
    actions.push({
      kind: 'viewDocuments',
      title: 'Documentos clínicos',
      onClick: () => handlers.viewClinicalDocuments?.(transfer),
    });
  }
  actions.push(editAction);
  if (handlers.convertTransferToHomeDischarge) {
    actions.push({
      kind: 'convert',
      title: 'Convertir a alta domicilio',
      onClick: () => void handlers.convertTransferToHomeDischarge?.(transfer.id),
    });
  }
  if (handlers.convertTransferToCma) {
    actions.push({
      kind: 'convert',
      title: 'Convertir a CMA',
      onClick: () => void handlers.convertTransferToCma?.(transfer.id),
    });
  }
  const invalidEpisodeId = transfer.isNested
    ? undefined
    : resolveAccreditedClinicalEpisodeId(transfer);
  const { markTransferInvalid } = handlers;
  if (markTransferInvalid && invalidEpisodeId) {
    actions.push({
      kind: 'invalid',
      title: 'Paciente no válido',
      onClick: () => markTransferInvalid(transfer, invalidEpisodeId),
    });
  }
  actions.push(deleteAction);
  return actions;
};
