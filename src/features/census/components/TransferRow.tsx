import type { UpdateTransferAction } from '@/types/movements';
import React, { useMemo, useState } from 'react';

import type { TransferData } from '@/types/domain/movements';
import type { AccreditedEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import {
  buildTransferRowActions,
  getTransferCenterLabel,
  getTransferEscortLabel,
} from '@/features/census/controllers/censusTransfersTableController';
import type { TransferRowViewModel } from '@/features/census/types/censusMovementRowViewModelTypes';
import { TransferRowView } from '@/features/census/components/TransferRowView';
import { buildTransferClinicalDocumentsPatientSnapshot } from '@/features/census/controllers/movementClinicalDocumentsController';
import { DeferredMovementClinicalDocumentsModal } from '@/features/census/components/DeferredMovementClinicalDocumentsModal';
import { normalizeCribDisplayText } from '@/services/terminology/cribTerminology';
import { DeferredHospitalizationReportsDialog } from './DeferredHospitalizationReportsDialog';
import { resolveIncompleteTransferFields } from '@/shared/census/censusEmailPreflightPolicy';
import {
  resolveMovementDocumentType,
  resolveMovementHistoricalAdmissionDate,
} from '@/types/domain/movements';

interface TransferRowActionHandlers {
  undoTransfer: (id: string) => void | Promise<void>;
  viewClinicalDocuments?: (transfer: TransferData) => void | Promise<void>;
  editTransfer: (transfer: TransferData) => void | Promise<void>;
  deleteTransfer: (id: string) => void | Promise<void>;
  convertTransferToHomeDischarge?: (id: string) => void | Promise<void>;
  convertTransferToCma?: (id: string) => void | Promise<void>;
  markTransferInvalid?: (
    transfer: TransferData,
    clinicalEpisodeId: AccreditedEpisodeId
  ) => void | Promise<void>;
}

export const resolveTransferRowViewModel = (
  item: TransferData,
  handlers: TransferRowActionHandlers
): TransferRowViewModel => ({
  kind: 'transfer',
  id: item.id,
  bedName: normalizeCribDisplayText(item.bedName),
  bedType: item.bedType,
  patientName: item.patientName,
  rut: item.rut,
  admissionDate: resolveMovementHistoricalAdmissionDate(item),
  diagnosis: item.diagnosis,
  movementDate: item.movementDate,
  movementTime: item.time,
  movementProvenance: item.movementProvenance,
  evacuationMethodLabel:
    item.evacuationMethod === 'Otro' ? item.evacuationMethodOther || '' : item.evacuationMethod,
  receivingCenterLabel: getTransferCenterLabel(item),
  transferEscortLabel: getTransferEscortLabel(item),
  missingFields: resolveIncompleteTransferFields(item),
  actions: buildTransferRowActions(item, handlers),
});

interface TransferRowProps {
  item: TransferData;
  recordDate: string;
  onUpdate?: UpdateTransferAction;
  onUndo: (id: string) => Promise<void>;
  onEdit: (item: TransferData) => void;
  onDelete: (id: string) => Promise<void>;
  onConvertToHomeDischarge?: (id: string) => Promise<void>;
  onConvertToCma?: (id: string) => Promise<void>;
  onMarkInvalid?: (item: TransferData, clinicalEpisodeId: AccreditedEpisodeId) => Promise<void>;
}

export const TransferRow: React.FC<TransferRowProps> = React.memo(
  ({
    item,
    recordDate,
    onUpdate,
    onUndo,
    onEdit,
    onDelete,
    onConvertToHomeDischarge,
    onConvertToCma,
    onMarkInvalid,
  }) => {
    const [showClinicalDocuments, setShowClinicalDocuments] = useState(false);
    const [showHospitalizationReports, setShowHospitalizationReports] = useState(false);
    const clinicalDocumentsPatient = useMemo(
      () => buildTransferClinicalDocumentsPatientSnapshot(item, recordDate),
      [item, recordDate]
    );
    const viewModel = resolveTransferRowViewModel(item, {
      undoTransfer: onUndo,
      viewClinicalDocuments: () => setShowClinicalDocuments(true),
      editTransfer: onEdit,
      deleteTransfer: onDelete,
      convertTransferToHomeDischarge: onConvertToHomeDischarge,
      convertTransferToCma: onConvertToCma,
      markTransferInvalid: onMarkInvalid,
    });

    return (
      <>
        <TransferRowView
          viewModel={viewModel}
          clinicalEpisodeId={item.clinicalEpisodeId}
          onSaveField={
            onUpdate
              ? async (field, value) => {
                  if (/^(otro|extrasistema)$/i.test(value.trim())) return false;
                  const updates =
                    field === 'method'
                      ? { evacuationMethod: value, evacuationMethodOther: '' }
                      : { receivingCenter: value, receivingCenterOther: '' };
                  return (await onUpdate(item.id, updates)) === true;
                }
              : undefined
          }
          recordDate={recordDate}
          onOpenEpicrisis={() => setShowHospitalizationReports(true)}
        />
        <DeferredMovementClinicalDocumentsModal
          isOpen={showClinicalDocuments}
          onClose={() => setShowClinicalDocuments(false)}
          patient={clinicalDocumentsPatient}
          currentDateString={item.movementDate || recordDate}
          bedId={clinicalDocumentsPatient.bedId || item.bedId}
        />
        {showHospitalizationReports && (
          <DeferredHospitalizationReportsDialog
            isOpen={showHospitalizationReports}
            onClose={() => setShowHospitalizationReports(false)}
            patientName={item.patientName}
            patientRun={item.rut}
            patientDocumentType={resolveMovementDocumentType(item)}
            currentEpisodeId={item.clinicalEpisodeId}
            admissionDate={resolveMovementHistoricalAdmissionDate(item)}
            censusDate={item.movementDate || recordDate}
          />
        )}
      </>
    );
  }
);

TransferRow.displayName = 'TransferRow';
