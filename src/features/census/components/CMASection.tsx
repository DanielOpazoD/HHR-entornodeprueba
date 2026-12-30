import React, { useCallback } from 'react';
import { Scissors } from 'lucide-react';

import { useDailyRecordMeta, useDailyRecordMovements } from '@/context/DailyRecordContext';
import { useDailyRecordBedActions } from '@/context/useDailyRecordScopedActions';
import { useCensusMovementActions } from '../context/CensusMovementActionsContext';
import { useConfirmDialog, useNotification } from '@/context/UIContext';
import type { CMAData } from '@/types/domain/movements';
import {
  CMA_TABLE_HEADERS,
  resolveMovementSectionState,
} from '@/features/census/controllers/censusMovementTableHeaders';
import { CMA_INVALID_CONFIRM_DIALOG } from '@/features/census/controllers/censusMovementActionConfirmController';
import { CensusMovementSection } from '@/features/census/components/CensusMovementSection';
import { CmaSectionRow } from '@/features/census/components/CmaSectionRow';
import { useCmaSectionActions } from '@/features/census/hooks/useCmaSectionActions';
import { useInvalidMovementEpisode } from '@/features/census/hooks/useInvalidMovementEpisode';

export const CMASection: React.FC = () => {
  const recordDate = useDailyRecordMeta()?.date || '';
  const movements = useDailyRecordMovements();
  const cma = movements ? movements.cma : null;
  const { convertCmaToHomeDischarge, convertCmaToTransfer, deleteCMA, undoCMA, updateCMA } =
    useCensusMovementActions();
  const { updatePatientMultiple } = useDailyRecordBedActions();
  const { confirm } = useConfirmDialog();
  const { error: notifyError } = useNotification();
  const sectionState = resolveMovementSectionState(cma);
  const {
    handleUpdate,
    handleUndo,
    handleDelete,
    handleConvertToDischarge,
    handleConvertToTransfer,
  } = useCmaSectionActions({
    confirm,
    notifyError,
    updateCMA,
    updatePatientMultiple,
    deleteCMA,
    undoCMA,
    convertCmaToHomeDischarge,
    convertCmaToTransfer,
  });
  const resolveCmaBedId = useCallback(
    (item: CMAData) => item.originalBedId?.trim() || item.bedName?.trim() || '',
    []
  );
  const { handleMarkMovementInvalid: handleMarkCmaInvalid } = useInvalidMovementEpisode({
    recordDate,
    confirmDialog: CMA_INVALID_CONFIRM_DIALOG,
    resolveBedId: resolveCmaBedId,
    deleteMovement: deleteCMA,
  });

  return (
    <CensusMovementSection
      model={sectionState}
      title="Hospitalización Diurna"
      subtitle="Cirugía Mayor Ambulatoria (CMA)"
      emptyMessage="Sin registros para el día seleccionado."
      icon={<Scissors size={18} />}
      iconClassName="bg-medical-50 text-medical-600"
      headers={CMA_TABLE_HEADERS}
      tableClassName="min-w-[60rem] table-fixed print:min-w-0 print:table-auto"
      getItemKey={item => item.id}
      renderRow={item => (
        <CmaSectionRow
          item={item}
          recordDate={recordDate}
          onUpdate={handleUpdate}
          onUndo={handleUndo}
          onDelete={handleDelete}
          onConvertToDischarge={handleConvertToDischarge}
          onConvertToTransfer={handleConvertToTransfer}
          onMarkInvalid={handleMarkCmaInvalid}
        />
      )}
    ></CensusMovementSection>
  );
};
