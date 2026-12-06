import React from 'react';
import type { ApplyDailyRecordPatch } from '@/application/shared/dailyRecordCoreContracts';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { TransferPaperworkDraft } from '@/types/domain/movements';
import type { PatientData } from '@/types/domain/patient';
import {
  preferRecentTransferPaperwork,
  savePreTransferPaperwork,
} from '@/features/census/controllers/preTransferPaperworkController';
import {
  applyTransferPaperworkAction,
  buildTransferPaperworkDraft,
  resolvePreTransferPaperworkPreview,
} from '@/features/census/controllers/transferPaperworkController';
import { useTransferPaperworkPolicy } from '@/features/census/hooks/useTransferPaperworkPolicy';
import { resolveTransferPaperworkPack } from '@/features/census/services/transfer-paperwork/catalog';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { TransferPaperworkDialog } from './TransferPaperworkDialog';

interface TransferModalPaperworkSessionProps {
  center: string;
  patient: PatientData;
  bedId: string;
  recordDate: string;
  subject: string;
  transferTime: string;
  receivingCenter: string;
  receivingCenterOther: string;
  evacuationMethod: string;
  evacuationMethodOther: string;
  transferEscort: string;
  currentDraft: TransferPaperworkDraft | undefined;
  earlierDraft: TransferPaperworkDraft | undefined;
  recordRef: React.RefObject<DailyRecord | null | undefined>;
  patchRecord: ApplyDailyRecordPatch;
  onDraftSaved: (draft: TransferPaperworkDraft) => void;
  onClose: () => void;
}

export const TransferModalPaperworkSession: React.FC<TransferModalPaperworkSessionProps> = ({
  center,
  patient,
  bedId,
  recordDate,
  subject,
  transferTime,
  receivingCenter,
  receivingCenterOther,
  evacuationMethod,
  evacuationMethodOther,
  transferEscort,
  currentDraft,
  earlierDraft,
  recordRef,
  patchRecord,
  onDraftSaved,
  onClose,
}) => {
  const pack = resolveTransferPaperworkPack(center);
  const paperworkPolicy = useTransferPaperworkPolicy(Boolean(pack));

  if (!pack) return null;

  const { sourceValues, assessments } = resolvePreTransferPaperworkPreview(
    patient,
    {
      time: transferTime,
      receivingCenter,
      receivingCenterOther,
      evacuationMethod,
      evacuationMethodOther,
      transferEscort,
    },
    recordDate
  );
  const previous = preferRecentTransferPaperwork(currentDraft, earlierDraft);

  const persist = async (draft: TransferPaperworkDraft): Promise<boolean> => {
    const liveRecord = recordRef.current;
    if (!liveRecord || liveRecord.date !== recordDate) return false;
    const session = guardAuthoringSession();
    try {
      session.check();
      const saved = await savePreTransferPaperwork({
        record: liveRecord,
        bedId,
        hospitalId: pack.id,
        subject,
        expectedCurrent: currentDraft,
        draft,
        patchRecord,
      });
      if (!saved || !session.isCurrent()) return false;
      onDraftSaved(draft);
      return true;
    } catch {
      return false;
    }
  };

  return (
    <TransferPaperworkDialog
      patientName={patient.patientName}
      hospitalLabel={pack.label}
      documents={pack.documents}
      packId={pack.id}
      policy={paperworkPolicy.policy}
      policyStatus={paperworkPolicy.status}
      sourceValues={sourceValues}
      assessments={assessments}
      initialValues={previous?.values ?? {}}
      initialDraft={previous}
      egressConfirmed={false}
      saveLabel="Guardar preparación"
      saveSuccessMessage="Preparación guardada. Puedes retomarla en el próximo turno."
      onSave={async values =>
        paperworkPolicy.status === 'ready' &&
        persist(
          buildTransferPaperworkDraft(
            pack,
            values,
            sourceValues,
            previous,
            new Date().toISOString(),
            paperworkPolicy.policy
          )
        )
      }
      onAction={async (values, action) => {
        if (paperworkPolicy.status !== 'ready') return undefined;
        const draft = applyTransferPaperworkAction(
          pack,
          action,
          values,
          sourceValues,
          previous,
          new Date().toISOString(),
          paperworkPolicy.policy
        );
        return draft && (await persist(draft)) ? draft : undefined;
      }}
      onClose={onClose}
    />
  );
};
