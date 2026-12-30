import { useCallback } from 'react';
import { useDailyRecordMeta, useDailyRecordMovements } from '@/context/DailyRecordContext';
import { useStabilityRules } from '@/hooks/useStabilityRules';
import { useCensusMovementActions } from '../context/CensusMovementActionsContext';
import { useConfirmDialog, useNotification } from '@/context/UIContext';
import { useCensusActionCommands } from '../context/censusActionContexts';
import { useMovementSectionModel } from './useMovementSectionModel';
import { useInvalidMovementEpisode } from './useInvalidMovementEpisode';
import type { TransferData } from '@/types/domain/movements';
import {
  buildMovementTypeConversionConfirmDialog,
  TRANSFER_DELETE_CONFIRM_DIALOG,
  TRANSFER_INVALID_CONFIRM_DIALOG,
} from '../controllers/censusMovementActionConfirmController';

export const useTransfersSectionModel = () => {
  const recordDate = useDailyRecordMeta()?.date || '';
  const movements = useDailyRecordMovements();
  const transfers = movements ? movements.transfers : null;
  const {
    updateTransfer,
    undoTransfer,
    deleteTransfer,
    convertTransferToHomeDischarge,
    convertTransferToCma,
  } = useCensusMovementActions();
  const { canPerformActions } = useStabilityRules(recordDate ? { date: recordDate } : null);
  const { handleEditTransfer } = useCensusActionCommands();
  const { confirm } = useConfirmDialog();
  const { error: notifyError } = useNotification();
  const sectionModel = useMovementSectionModel({
    items: transfers,
    undoErrorTitle: 'No se pudo deshacer traslado',
    undoSuccessTitle: 'Traslado deshecho',
    undoSuccessMessage: 'El paciente volvió a su cama.',
    onUndo: undoTransfer,
    deleteDialog: TRANSFER_DELETE_CONFIRM_DIALOG,
    deleteErrorTitle: 'No se pudo eliminar traslado',
    onDelete: deleteTransfer,
  });
  const resolveTransferBedId = useCallback((transfer: TransferData) => transfer.bedId, []);
  const { handleMarkMovementInvalid: handleMarkTransferInvalid } = useInvalidMovementEpisode({
    recordDate,
    confirmDialog: TRANSFER_INVALID_CONFIRM_DIALOG,
    resolveBedId: resolveTransferBedId,
    deleteMovement: deleteTransfer,
  });

  const runConversion = async (
    target: 'alta domicilio' | 'CMA',
    convert: (id: string) => void,
    id: string
  ) => {
    try {
      if (await confirm(buildMovementTypeConversionConfirmDialog('traslado', target))) convert(id);
    } catch {
      notifyError('No se pudo convertir', 'No se pudo confirmar el cambio de tipo de egreso.');
    }
  };

  return {
    recordDate,
    updateTransfer: canPerformActions ? updateTransfer : undefined,
    sectionModel,
    handleEditTransfer,
    handleConvertTransferToHomeDischarge: (id: string) =>
      runConversion('alta domicilio', convertTransferToHomeDischarge, id),
    handleConvertTransferToCma: (id: string) => runConversion('CMA', convertTransferToCma, id),
    handleMarkTransferInvalid,
  };
};
