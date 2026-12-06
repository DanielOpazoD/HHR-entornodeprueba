import React, { useRef, useState } from 'react';
import { Baby, ChevronRight, ClipboardList, Share2 } from 'lucide-react';
import { getTimeRoundedToStep } from '@/utils/dateRangeUtils';
import { BaseModal } from '@/components/shared/BaseModal';
import { TransferEvacuationSection } from '@/features/census/components/movements/transfer/TransferEvacuationSection';
import { TransferReceivingSection } from '@/features/census/components/movements/transfer/TransferReceivingSection';
import { MovementDateTimeField } from '@/features/census/components/movements/shared/MovementDateTimeField';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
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
      size="xl"
      headerIconColor="text-blue-600"
      variant="white"
      bodyClassName="transfer-entry p-4 sm:p-5"
    >
      <div className="space-y-4">
        {patient && (
          <p className="break-words text-sm font-semibold text-slate-900">{patient.patientName}</p>
        )}
        <div className="grid gap-3 sm:grid-cols-[1.5fr_1fr]">
          <TransferReceivingSection
            receivingCenter={receivingCenter}
            receivingCenterOther={receivingCenterOther}
            otherCenterError={errors.otherCenter}
            onReceivingCenterChange={value => onUpdate('receivingCenter', value)}
            onReceivingCenterOtherChange={setReceivingCenterOther}
          />

          <MovementDateTimeField
            containerClassName="transfer-entry-time"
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
        </div>
        {pack && (
          <div>
            <button
              type="button"
              disabled={!canPrepare || loadingPaperwork === paperworkKey}
              onClick={() => void openPaperwork()}
              className="flex min-h-14 w-full items-center gap-3 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-left text-blue-900 hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-60"
            >
              <ClipboardList size={20} aria-hidden="true" className="shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-bold">
                  {loadingPaperwork === paperworkKey
                    ? 'Buscando preparación…'
                    : storedDraft
                      ? 'Retomar formularios'
                      : 'Preparar formularios'}
                </span>
                <span className="block text-xs text-blue-900">
                  {pack.documents.length} {pack.documents.length === 1 ? 'documento' : 'documentos'}
                  {storedDraft ? ' · Borrador guardado' : ' para completar y descargar'}
                </span>
              </span>
              <ChevronRight size={18} aria-hidden="true" />
            </button>
            {!canPrepare && (
              <p className="mt-1 text-xs text-slate-700">
                Vuelve a abrir el traslado cuando el Censo tenga los datos de esta cama.
              </p>
            )}
          </div>
        )}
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
        {!isEditing && hasClinicalCrib && (
          <p className="flex items-start gap-2 rounded-md bg-blue-50 p-2 text-sm text-blue-900">
            <Baby size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
            <span>
              <strong>Cuna RN detectada.</strong> Se generará un traslado adicional para{' '}
              {clinicalCribName || 'RN'}.
            </span>
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 pt-3">
          {!isEditing && (
            <p className="basis-full text-xs text-slate-600">
              Al confirmar se registrará el traslado clínico como egreso de esta cama.
            </p>
          )}
          <button type="button" onClick={closeTransfer} className={buttonClassName('ghost')}>
            Cancelar
          </button>
          <button type="button" onClick={submit} className={buttonClassName('primary')}>
            {isEditing ? 'Guardar Cambios' : 'Confirmar Traslado'}
          </button>
        </div>
      </div>
    </BaseModal>
  );
};
