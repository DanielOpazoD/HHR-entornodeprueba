import type { TransferData } from '@/types/domain/movements';
import { buildCensusMovementTableHeaders } from './censusMovementTableHeaders';
import { buildMovementRowActions } from '@/features/census/controllers/censusMovementRowActionsController';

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
  openPaperwork?: () => void;
  undoTransfer: (id: string) => void;
  editTransfer: (transfer: TransferData) => void;
  deleteTransfer: (id: string) => void;
  convertTransferToHomeDischarge?: (id: string) => void;
  convertTransferToCma?: (id: string) => void;
}

export const buildTransferRowActions = (
  transfer: TransferData,
  handlers: TransferRowActionHandlers
) => {
  const [undoAction, editAction, deleteAction] = buildMovementRowActions(transfer, {
    onUndo: handlers.undoTransfer,
    onEdit: handlers.editTransfer,
    onDelete: handlers.deleteTransfer,
  });
  const actions = [undoAction, editAction];
  if (handlers.openPaperwork) {
    actions.push({
      kind: 'viewDocuments',
      title: 'Formularios de traslado',
      onClick: handlers.openPaperwork,
    });
  }
  if (handlers.convertTransferToHomeDischarge) {
    actions.push({
      kind: 'convert' as const,
      title: 'Convertir a alta domicilio',
      onClick: () => void handlers.convertTransferToHomeDischarge?.(transfer.id),
    });
  }
  if (handlers.convertTransferToCma) {
    actions.push({
      kind: 'convert' as const,
      title: 'Convertir a CMA',
      onClick: () => void handlers.convertTransferToCma?.(transfer.id),
    });
  }
  actions.push(deleteAction);
  return actions;
};
