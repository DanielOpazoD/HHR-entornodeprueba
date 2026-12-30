import { useCallback } from 'react';
import { useDailyRecordMeta, useDailyRecordMovements } from '@/context/DailyRecordContext';
import { useCensusMovementActions } from '../context/CensusMovementActionsContext';
import { useConfirmDialog, useNotification } from '@/context/UIContext';
import { useCensusActionCommands } from '../context/censusActionContexts';
import { useMovementSectionModel } from './useMovementSectionModel';
import { useInvalidMovementEpisode } from './useInvalidMovementEpisode';
import type { DischargeData } from '@/types/domain/movements';
import {
  buildMovementTypeConversionConfirmDialog,
  DISCHARGE_DELETE_CONFIRM_DIALOG,
  DISCHARGE_INVALID_CONFIRM_DIALOG,
} from '../controllers/censusMovementActionConfirmController';

export const useDischargesSectionModel = () => {
  const recordDate = useDailyRecordMeta()?.date || '';
  const movements = useDailyRecordMovements();
  const discharges = movements ? movements.discharges : null;
  const {
    undoDischarge,
    deleteDischarge,
    updateDischarge,
    convertDischargeToCma,
    convertDischargeToTransfer,
  } = useCensusMovementActions();
  const { handleEditDischarge } = useCensusActionCommands();
  const { confirm } = useConfirmDialog();
  const { error: notifyError } = useNotification();
  const sectionModel = useMovementSectionModel({
    items: discharges,
    undoErrorTitle: 'No se pudo deshacer alta',
    undoSuccessTitle: 'Alta deshecha',
    undoSuccessMessage: 'El paciente volvió a su cama.',
    onUndo: undoDischarge,
    deleteDialog: DISCHARGE_DELETE_CONFIRM_DIALOG,
    deleteErrorTitle: 'No se pudo eliminar alta',
    onDelete: deleteDischarge,
  });
  const resolveDischargeBedId = useCallback((discharge: DischargeData) => discharge.bedId, []);
  const { handleMarkMovementInvalid: handleMarkDischargeInvalid } = useInvalidMovementEpisode({
    recordDate,
    confirmDialog: DISCHARGE_INVALID_CONFIRM_DIALOG,
    resolveBedId: resolveDischargeBedId,
    deleteMovement: deleteDischarge,
  });
  const handleConvertDischargeToCma = async (id: string) => {
    let confirmed = false;
    try {
      confirmed = await confirm({
        ...buildMovementTypeConversionConfirmDialog('alta domicilio', 'CMA'),
      });
    } catch {
      notifyError('No se pudo convertir', 'No se pudo confirmar el cambio de tipo de egreso.');
      return;
    }

    if (confirmed) {
      convertDischargeToCma(id);
    }
  };
  const handleConvertDischargeToTransfer = async (id: string) => {
    try {
      if (await confirm(buildMovementTypeConversionConfirmDialog('alta domicilio', 'traslado'))) {
        convertDischargeToTransfer(id);
      }
    } catch {
      notifyError('No se pudo convertir', 'No se pudo confirmar el cambio de tipo de egreso.');
    }
  };

  return {
    recordDate,
    sectionModel,
    handleEditDischarge,
    updateDischarge,
    handleConvertDischargeToCma,
    handleConvertDischargeToTransfer,
    handleMarkDischargeInvalid,
  };
};
