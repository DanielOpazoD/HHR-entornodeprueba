import React from 'react';
import { Scissors } from 'lucide-react';

import { useDailyRecordBedActions } from '@/context/useDailyRecordScopedActions';
import { useCensusMovementActions } from '../context/CensusMovementActionsContext';
import { useConfirmDialog, useNotification } from '@/context/UIContext';
import {
  CMA_TABLE_HEADERS,
  resolveMovementSectionState,
} from '@/features/census/controllers/censusMovementTableHeaders';
import { CensusMovementSection } from '@/features/census/components/CensusMovementSection';
import { CmaSectionRow } from '@/features/census/components/CmaSectionRow';
import { useCmaSectionActions } from '@/features/census/hooks/useCmaSectionActions';
import { useCensusMovementData } from '@/features/census/hooks/useCensusMovementData';

export const CMASection: React.FC = () => {
  const { cma, recordDate } = useCensusMovementData();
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

  return (
    <CensusMovementSection
      model={sectionState}
      title="Hospitalización Diurna"
      subtitle="CMA / PMA"
      emptyMessage="Sin registros para el día seleccionado."
      icon={<Scissors size={18} />}
      iconClassName="bg-medical-50 text-medical-600"
      headers={CMA_TABLE_HEADERS}
      tableClassName="w-full text-sm text-left"
      bodyClassName="divide-y divide-slate-100"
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
        />
      )}
    ></CensusMovementSection>
  );
};
