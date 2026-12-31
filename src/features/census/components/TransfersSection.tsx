import React from 'react';
import { ArrowRightLeft } from 'lucide-react';
import { TRANSFERS_TABLE_HEADERS } from '@/features/census/controllers/censusTransfersTableController';
import { CensusMovementSection } from '@/features/census/components/CensusMovementSection';
import { TransferRow } from '@/features/census/components/TransferRow';
import { useTransfersSectionModel } from '@/features/census/hooks/useTransfersSectionModel';

// Interface for props removed as data comes from context

export const TransfersSection: React.FC = () => {
  const {
    recordDate,
    canEditTransfers,
    sectionModel,
    handleEditTransfer,
    handleConvertTransferToHomeDischarge,
    handleConvertTransferToCma,
    handleMarkTransferInvalid,
  } = useTransfersSectionModel();

  return (
    <CensusMovementSection
      model={sectionModel}
      title="Traslados"
      emptyMessage="Sin registros para el día seleccionado."
      icon={<ArrowRightLeft size={18} />}
      iconClassName="bg-blue-50 text-blue-600"
      headers={TRANSFERS_TABLE_HEADERS}
      tableClassName="min-w-[60rem] table-fixed print:min-w-0 print:table-auto"
      getItemKey={item => item.id}
      renderRow={item => (
        <TransferRow
          item={item}
          recordDate={recordDate}
          onUndo={sectionModel.handleUndo}
          canEdit={canEditTransfers}
          onEdit={handleEditTransfer}
          onDelete={sectionModel.handleDelete}
          onConvertToHomeDischarge={handleConvertTransferToHomeDischarge}
          onConvertToCma={handleConvertTransferToCma}
          onMarkInvalid={handleMarkTransferInvalid}
        />
      )}
    />
  );
};
