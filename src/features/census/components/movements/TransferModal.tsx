import React, { useRef, useState } from 'react';
import { Baby, ClipboardList, Share2 } from 'lucide-react';
import { getTimeRoundedToStep } from '@/utils/dateUtils';
import { BaseModal } from '@/components/shared/BaseModal';
import { TransferEvacuationSection } from '@/features/census/components/movements/transfer/TransferEvacuationSection';
import { TransferReceivingSection } from '@/features/census/components/movements/transfer/TransferReceivingSection';
import { MovementDateTimeField } from '@/features/census/components/movements/shared/MovementDateTimeField';
import { MovementFinalStateNotice } from '@/features/census/components/movements/shared/MovementFinalStateNotice';
import { useTransferModalForm } from '@/features/census/components/movements/useTransferModalForm';
import { useTransferPaperworkPolicy } from '@/features/census/hooks/useTransferPaperworkPolicy';
import type { TransferModalProps } from '@/features/census/types/censusActionModalContracts';
import { useOptionalDailyRecordRecord } from '@/context/DailyRecordContext';
import { useOptionalDailyRecordPatch } from '@/context/useDailyRecordScopedActions';
import { useOptionalRepositories } from '@/context/RepositoryContext';
import { useLatestRef } from '@/hooks/useLatestRef';
import type { TransferPaperworkDraft } from '@/types/domain/movements';
import {
  readPreviousTransferPaperwork,
  getPreparedPaperworkForHospital,
  preferRecentTransferPaperwork,
  savePreTransferPaperwork,
} from '@/features/census/controllers/preTransferPaperworkController';
import { getTransferCenterLabel } from '@/features/census/controllers/censusTransfersTableController';
import {
  applyTransferPaperworkAction,
  buildTransferPaperworkDraft,
  getTransferPaperworkSubject,
  isTransferPaperworkEnabled,
  resolvePreTransferPaperworkPreview,
} from '@/features/census/controllers/transferPaperworkController';
import { resolveTransferPaperworkPack } from '@/features/census/services/transfer-paperwork/catalog';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { TransferPaperworkDialog } from './transfer/TransferPaperworkDialog';

export type { TransferUpdateField } from '@/features/census/types/censusActionModalContracts';

interface OpenPaperwork {
  visible: boolean;
  key: string;
  current: TransferPaperworkDraft | undefined;
  earlier: TransferPaperworkDraft | undefined;
}

export const TransferModal: React.FC<TransferModalProps> = ({
  bedId,
  isOpen,
  isEditing,
  evacuationMethod,
  evacuationMethodOther,
  receivingCenter,
  receivingCenterOther,
  transferEscort,
  onUpdate,
  onClose,
  onConfirm,
  hasClinicalCrib,
  clinicalCribName,
  initialTime,
  initialMovementDate,
  diagnosis,
  recordDate = '',
}) => {
  const record = useOptionalDailyRecordRecord();
  const patchRecord = useOptionalDailyRecordPatch();
  const repository = useOptionalRepositories()?.dailyRecord;
  const recordRef = useLatestRef(record);
  const patient =
    isOpen && !isEditing && bedId && record?.date === recordDate ? record.beds[bedId] : undefined;
  const center = getTransferCenterLabel({ receivingCenter, receivingCenterOther });
  const pack =
    isOpen && !isEditing && isTransferPaperworkEnabled()
      ? resolveTransferPaperworkPack(center)
      : undefined;
  const canPrepare = Boolean(patient?.patientName && patchRecord && recordDate);
  const subject = patient ? getTransferPaperworkSubject(patient) : '';
  const paperworkKey = JSON.stringify([recordDate, bedId, subject, pack?.id]);
  const paperworkKeyRef = useLatestRef(paperworkKey);
  const openingId = useRef(0);
  const [loadingPaperwork, setLoadingPaperwork] = useState<string>();
  const [openedPaperwork, setOpenedPaperwork] = useState<OpenPaperwork>();
  const activePaperwork =
    openedPaperwork?.visible && openedPaperwork.key === paperworkKey ? openedPaperwork : undefined;
  const paperworkPolicy = useTransferPaperworkPolicy(Boolean(activePaperwork && pack));
  const storedDraft = pack ? getPreparedPaperworkForHospital(patient, pack.id) : undefined;

  const openPaperwork = async () => {
    if (!patient || !pack || !recordDate) return;
    const request = ++openingId.current;
    const session = guardAuthoringSession();
    if (!session.isCurrent()) return;
    setLoadingPaperwork(paperworkKey);
    const earlier = await readPreviousTransferPaperwork(
      repository,
      recordDate,
      patient,
      pack.id,
      session.isCurrent
    );
    if (request !== openingId.current) return;
    setLoadingPaperwork(undefined);
    if (paperworkKeyRef.current !== paperworkKey || !session.isCurrent()) return;
    const currentPatient = bedId ? recordRef.current?.beds[bedId] : undefined;
    const current = getPreparedPaperworkForHospital(currentPatient, pack.id);
    setOpenedPaperwork({ visible: true, key: paperworkKey, current, earlier });
  };

  const closeTransfer = () => {
    openingId.current++;
    setLoadingPaperwork(undefined);
    setOpenedPaperwork(undefined);
    onClose();
  };

  const {
    transferDate,
    transferTime,
    movementBounds,
    errors,
    isPredefinedEscort,
    setTransferDate,
    setTransferTime,
    setReceivingCenterOther,
    setEvacuationMethodOther,
    setTransferEscortValue,
    handleEscortChange,
    handleEvacuationChange,
    submit,
  } = useTransferModalForm({
    isOpen,
    recordDate,
    includeMovementDate: isEditing,
    initialTime,
    initialMovementDate,
    evacuationMethod,
    evacuationMethodOther,
    receivingCenter,
    receivingCenterOther,
    transferEscort,
    diagnosis,
    onUpdate,
    onConfirm: data => {
      const recoveredDraft =
        pack && openedPaperwork?.key === paperworkKey
          ? preferRecentTransferPaperwork(
              storedDraft,
              preferRecentTransferPaperwork(openedPaperwork.current, openedPaperwork.earlier)
            )
          : undefined;
      onConfirm(
        pack && recoveredDraft
          ? {
              ...data,
              preparedPaperwork: { hospitalId: pack.id, subject, draft: recoveredDraft },
            }
          : data
      );
    },
    resolveDefaultTime: getTimeRoundedToStep,
  });

  if (activePaperwork && patient && pack && bedId && patchRecord) {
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
    const previous = preferRecentTransferPaperwork(
      activePaperwork.current,
      activePaperwork.earlier
    );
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
          expectedCurrent: activePaperwork.current,
          draft,
          patchRecord,
        });
        if (!saved || !session.isCurrent()) return false;
        setOpenedPaperwork(current =>
          current?.key === paperworkKey ? { ...current, current: draft } : current
        );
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
        onClose={() =>
          setOpenedPaperwork(current => (current ? { ...current, visible: false } : current))
        }
      />
    );
  }

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={closeTransfer}
      title={isEditing ? 'Editar Traslado' : 'Confirmar Traslado'}
      icon={<Share2 size={16} />}
      size="md"
      headerIconColor="text-blue-600"
      variant="white"
    >
      <div className="space-y-5">
        {!isEditing && (
          <MovementFinalStateNotice tone="blue">
            Se registrará el traslado clínico para esta cama del censo.
          </MovementFinalStateNotice>
        )}

        {!isEditing && hasClinicalCrib && (
          <div className="p-3 bg-blue-50/50 border border-blue-100 rounded-lg flex items-start gap-2 animate-fade-in mb-2">
            <Baby className="text-blue-500 mt-0.5 shrink-0" size={14} />
            <div className="space-y-0.5">
              <p className="text-[9px] font-bold text-blue-900 uppercase tracking-tight">
                Cuna RN detectada
              </p>
              <p className="text-[10px] text-blue-800/80 leading-tight">
                Se generará un traslado adicional para {clinicalCribName || 'RN'}.
              </p>
            </div>
          </div>
        )}

        <div className="space-y-4">
          <TransferEvacuationSection
            evacuationMethod={evacuationMethod}
            evacuationMethodOther={evacuationMethodOther}
            transferEscort={transferEscort}
            isPredefinedEscort={isPredefinedEscort}
            evacuationOtherError={errors.otherEvacuation}
            escortError={errors.escort}
            onEvacuationMethodChange={handleEvacuationChange}
            onEvacuationMethodOtherChange={setEvacuationMethodOther}
            onEscortSelectChange={handleEscortChange}
            onEscortValueChange={setTransferEscortValue}
          />

          <TransferReceivingSection
            receivingCenter={receivingCenter}
            receivingCenterOther={receivingCenterOther}
            otherCenterError={errors.otherCenter}
            onReceivingCenterChange={value => onUpdate('receivingCenter', value)}
            onReceivingCenterOtherChange={setReceivingCenterOther}
          />

          <MovementDateTimeField
            label={isEditing ? 'Fecha y Hora de Traslado' : 'Hora de Traslado'}
            showDateInput={isEditing}
            dateValue={transferDate}
            timeValue={transferTime}
            minDate={movementBounds.minDate}
            maxDate={movementBounds.maxDate}
            nextDay={movementBounds.nextDay}
            nextDayMaxTime={movementBounds.nextDayMaxTime}
            timeError={errors.time}
            dateTimeError={errors.dateTime}
            tone="blue"
            onDateChange={setTransferDate}
            onTimeChange={setTransferTime}
          />

          {isEditing && (
            <label className="block text-xs font-medium text-slate-600">
              Diagnóstico de egreso
              <textarea
                className="mt-1 min-h-20 w-full rounded border border-slate-200 bg-white p-2 text-sm text-slate-700 focus:border-blue-400 focus:outline-none focus:ring-1 focus:ring-blue-400"
                value={diagnosis || ''}
                onChange={event => onUpdate('diagnosis', event.target.value)}
              />
            </label>
          )}
          {pack && (
            <div className="space-y-2 rounded-xl border border-blue-100 bg-blue-50/70 p-3 sm:p-4">
              <button
                type="button"
                disabled={!canPrepare || loadingPaperwork === paperworkKey}
                onClick={() => void openPaperwork()}
                className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-blue-200 bg-white px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-100 disabled:opacity-60"
              >
                <ClipboardList size={16} aria-hidden="true" />
                {loadingPaperwork === paperworkKey
                  ? 'Buscando preparación…'
                  : 'Preparar formularios'}
              </button>
              {!canPrepare && (
                <p className="text-sm text-slate-700">
                  Vuelve a abrir el traslado cuando el Censo tenga los datos de esta cama.
                </p>
              )}
              {storedDraft && (
                <p className="text-xs text-slate-600">Hay una preparación guardada en el censo.</p>
              )}
            </div>
          )}
        </div>

        <div className="pt-6 flex justify-end items-center gap-4">
          <button
            onClick={closeTransfer}
            className="text-slate-500 hover:text-slate-700 text-sm font-semibold transition-colors"
          >
            Cancelar
          </button>
          <button
            onClick={submit}
            className="px-6 py-2.5 bg-blue-600 text-white rounded-lg text-sm font-bold shadow-md shadow-blue-600/10 hover:bg-blue-700 transition-all transform active:scale-95"
          >
            {isEditing ? 'Guardar Cambios' : 'Confirmar Traslado'}
          </button>
        </div>
      </div>
    </BaseModal>
  );
};
