import React from 'react';
import type { UpdateTransferAction } from '@/types/movements';
import type { TransferData, TransferPaperworkDraft } from '@/types/domain/movements';
import { TransferPaperworkDialog } from './TransferPaperworkDialog';
import {
  applyTransferPaperworkAction,
  buildTransferPaperworkDraft,
  getRecordedTransferAssessments,
  getSavedMovementPaperwork,
  getTransferPaperworkSourceValues,
  type TransferPaperworkAction,
} from '@/features/census/controllers/transferPaperworkController';
import { resolveTransferPaperworkPack } from '@/features/census/services/transfer-paperwork/catalog';
import { useTransferPaperworkPolicy } from '@/features/census/hooks/useTransferPaperworkPolicy';

interface TransferRowPaperworkModalProps {
  item: TransferData;
  recordDate: string;
  center: string;
  sessionRevision?: string;
  onUpdate?: UpdateTransferAction;
  onRevisionSaved: (revision: string) => void;
  onClose: () => void;
}

export const TransferRowPaperworkModal: React.FC<TransferRowPaperworkModalProps> = ({
  item,
  recordDate,
  center,
  sessionRevision,
  onUpdate,
  onRevisionSaved,
  onClose,
}) => {
  const pack = resolveTransferPaperworkPack(center);
  const savedDraft = pack ? getSavedMovementPaperwork(item, pack.id) : undefined;
  const savedRevision = pack ? item.paperwork?.[pack.id]?.updatedAt : undefined;
  const paperworkPolicy = useTransferPaperworkPolicy(Boolean(pack));
  const paperworkSources = getTransferPaperworkSourceValues(item, recordDate);

  const persistPaperwork = async (
    values: Record<string, string>,
    action?: TransferPaperworkAction
  ): Promise<TransferPaperworkDraft | undefined> => {
    if (
      !onUpdate ||
      !pack ||
      paperworkPolicy.status !== 'ready' ||
      savedRevision !== sessionRevision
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
      { packId: pack.id, revision: sessionRevision }
    );
    if (saved !== true) return undefined;
    onRevisionSaved(draft.updatedAt);
    return draft;
  };

  return (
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
      onClose={onClose}
    />
  );
};
