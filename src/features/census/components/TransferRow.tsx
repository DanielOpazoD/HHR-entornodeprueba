import type { UpdateTransferAction } from '@/types/movements';
import React, { useState } from 'react';

import type { TransferData, TransferPaperworkDraft } from '@/types/domain/movements';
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
  applyTransferPaperworkAction,
  buildTransferPaperworkDraft,
  getRecordedTransferAssessments,
  getSavedMovementPaperwork,
  getTransferPaperworkSourceValues,
  isTransferPaperworkEnabled,
  type TransferPaperworkAction,
} from '@/features/census/controllers/transferPaperworkController';
import { resolveTransferPaperworkPack } from '@/features/census/services/transfer-paperwork/catalog';
import { useTransferPaperworkPolicy } from '@/features/census/hooks/useTransferPaperworkPolicy';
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
    const savedDraft = pack ? getSavedMovementPaperwork(item, pack.id) : undefined;
    const savedRevision = pack ? item.paperwork?.[pack.id]?.updatedAt : undefined;
    const showPaperwork = paperworkSession?.center === center;
    const paperworkPolicy = useTransferPaperworkPolicy(Boolean(showPaperwork && pack));
    const paperworkSources = showPaperwork
      ? getTransferPaperworkSourceValues(item, recordDate)
      : {};

    const persistPaperwork = async (
      values: Record<string, string>,
      action?: TransferPaperworkAction
    ): Promise<TransferPaperworkDraft | undefined> => {
      if (
        !onUpdate ||
        !pack ||
        !showPaperwork ||
        paperworkPolicy.status !== 'ready' ||
        savedRevision !== paperworkSession.revision
      ) {
        return undefined;
      }
      const updatedAt = new Date().toISOString();
      const draft = action
        ? applyTransferPaperworkAction(
            pack,
            action,
            values,
            paperworkSources,
            savedDraft,
            updatedAt,
            paperworkPolicy.policy
          )
        : buildTransferPaperworkDraft(
            pack,
            values,
            paperworkSources,
            savedDraft,
            updatedAt,
            paperworkPolicy.policy
          );
      if (!draft) return undefined;
      const saved = await onUpdate(
        item.id,
        { paperwork: { ...item.paperwork, [pack.id]: draft } },
        { packId: pack.id, revision: paperworkSession.revision }
      );
      if (saved !== true) return undefined;
      setPaperworkSession({ center, revision: draft.updatedAt });
      return draft;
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
              ? () => setPaperworkSession({ center, revision: savedRevision })
              : undefined
          }
        />
        {showPaperwork && (
          <TransferPaperworkDialog
            patientName={item.patientName}
            hospitalLabel={pack?.label || center || 'Destino sin informar'}
            documents={pack?.documents || []}
            packId={pack?.id}
            policy={paperworkPolicy.policy}
            policyStatus={pack ? paperworkPolicy.status : 'ready'}
            sourceValues={paperworkSources}
            initialDraft={savedDraft}
            initialValues={savedDraft?.values || {}}
            assessments={getRecordedTransferAssessments(item)}
            egressConfirmed
            onSave={
              onUpdate && pack ? async values => Boolean(await persistPaperwork(values)) : undefined
            }
            onAction={onUpdate && pack ? persistPaperwork : undefined}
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
