import type { UpdateTransferAction } from '@/types/movements';
import React, { useState } from 'react';

import type { TransferData } from '@/types/domain/movements';
import {
  buildTransferRowActions,
  getTransferCenterLabel,
  getTransferEscortLabel,
} from '@/features/census/controllers/censusTransfersTableController';
import type { TransferRowViewModel } from '@/features/census/types/censusMovementRowViewModelTypes';
import { TransferRowView } from '@/features/census/components/TransferRowView';
import { normalizeCribDisplayText } from '@/services/terminology/cribTerminology';
import { DeferredHospitalizationReportsDialog } from './DeferredHospitalizationReportsDialog';
import { TransferPaperworkDialog } from './movements/transfer/TransferPaperworkDialog';
import {
  buildTransferPaperworkDraft,
  getRecordedTransferAssessments,
  getTransferPaperworkSourceValues,
  isTransferPaperworkEnabled,
} from '@/features/census/controllers/transferPaperworkController';
import { resolveTransferPaperworkPack } from '@/features/census/services/transfer-paperwork/catalog';
import {
  resolveMovementDocumentType,
  resolveMovementHistoricalAdmissionDate,
} from '@/types/domain/movements';

interface TransferRowActionHandlers {
  undoTransfer: (id: string) => void | Promise<void>;
  editTransfer: (transfer: TransferData) => void | Promise<void>;
  deleteTransfer: (id: string) => void | Promise<void>;
  convertTransferToHomeDischarge?: (id: string) => void | Promise<void>;
  convertTransferToCma?: (id: string) => void | Promise<void>;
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
  }) => {
    const [showHospitalizationReports, setShowHospitalizationReports] = useState(false);
    const [paperworkSession, setPaperworkSession] = useState<{
      center: string;
      revision?: string;
    }>();
    const viewModel = resolveTransferRowViewModel(item, {
      undoTransfer: onUndo,
      editTransfer: onEdit,
      deleteTransfer: onDelete,
      convertTransferToHomeDischarge: onConvertToHomeDischarge,
      convertTransferToCma: onConvertToCma,
    });
    const center = viewModel.receivingCenterLabel;
    const pack = isTransferPaperworkEnabled() ? resolveTransferPaperworkPack(center) : undefined;
    const savedDraft = pack ? item.paperwork?.[pack.id] : undefined;
    const showPaperwork = paperworkSession?.center === center;
    const paperworkSources = showPaperwork
      ? getTransferPaperworkSourceValues(item, recordDate)
      : {};

    const savePaperwork = async (values: Record<string, string>): Promise<boolean> => {
      if (
        !onUpdate ||
        !pack ||
        !showPaperwork ||
        savedDraft?.updatedAt !== paperworkSession.revision
      ) {
        return false;
      }
      const draft = buildTransferPaperworkDraft(
        pack,
        values,
        paperworkSources,
        savedDraft,
        new Date().toISOString()
      );
      const saved = await onUpdate(item.id, {
        paperwork: { ...item.paperwork, [pack.id]: draft },
      });
      if (saved !== true) return false;
      setPaperworkSession({ center, revision: draft.updatedAt });
      return true;
    };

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
          onOpenPaperwork={
            isTransferPaperworkEnabled()
              ? () => setPaperworkSession({ center, revision: savedDraft?.updatedAt })
              : undefined
          }
        />
        {showPaperwork && (
          <TransferPaperworkDialog
            patientName={item.patientName}
            hospitalLabel={pack?.label || center || 'Destino sin informar'}
            documents={pack?.documents || []}
            sourceValues={paperworkSources}
            initialValues={savedDraft?.values || {}}
            assessments={getRecordedTransferAssessments(item)}
            onSave={onUpdate && pack ? savePaperwork : undefined}
            onClose={() => setPaperworkSession(undefined)}
          />
        )}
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
