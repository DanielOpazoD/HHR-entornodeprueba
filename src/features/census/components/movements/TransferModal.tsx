import React, { useRef, useState } from 'react';
import { Baby, ChevronRight, ClipboardList, Share2 } from 'lucide-react';
import {
  formatMovementOutsideExportDayNotice,
  isDischargeOrTransferIncludedInCensusExportDay,
} from '@/domain/movements/movementExportDatePolicy';
import { getTimeRoundedToStep } from '@/utils/dateRangeUtils';
import { BaseModal } from '@/components/shared/BaseModal';
import { TransferEvacuationSection } from '@/features/census/components/movements/transfer/TransferEvacuationSection';
import { TransferReceivingSection } from '@/features/census/components/movements/transfer/TransferReceivingSection';
import { MovementDateTimeField } from '@/features/census/components/movements/shared/MovementDateTimeField';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { useTransferModalForm } from '@/features/census/components/movements/useTransferModalForm';
import type { TransferModalProps } from '@/features/census/types/censusActionModalContracts';
import { useOptionalDailyRecordRecord } from '@/context/DailyRecordContext';
import { useOptionalDailyRecordPatch } from '@/context/useDailyRecordScopedActions';
import { useRepositories } from '@/context/RepositoryContext';
import { useLatestRef } from '@/hooks/useLatestRef';
import type { TransferPaperworkDraft } from '@/types/domain/movements';
import {
  readPreviousTransferPaperwork,
  getPreparedPaperworkForHospital,
  preferRecentTransferPaperwork,
} from '@/features/census/controllers/preTransferPaperworkController';
import { getTransferCenterLabel } from '@/features/census/controllers/censusTransfersTableController';
import { getTransferPaperworkSubject } from '@/features/census/controllers/transferPaperworkSubject';
import { isTransferPaperworkEnabled } from '@/features/census/services/transfer-paperwork/pilotFlag';
import { useActiveFeature } from '@/hooks/useActiveFeature';
import { useAuth } from '@/context/AuthContext';
import { resolveTransferPaperworkPackSummary } from '@/features/census/services/transfer-paperwork/catalogSummary';
import { guardAuthoringSession } from '@/services/session/authoringSession';

const LazyTransferModalPaperworkSession = React.lazy(() =>
  import('./transfer/TransferModalPaperworkSession').then(module => ({
    default: module.TransferModalPaperworkSession,
  }))
);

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
  const { role } = useAuth();
  const transferPaperworkFeatureEnabled = useActiveFeature('transferPaperwork');
  const record = useOptionalDailyRecordRecord();
  const patchRecord = useOptionalDailyRecordPatch();
  const repository = useRepositories()?.dailyRecord;
  const recordRef = useLatestRef(record);
  const patient =
    isOpen && !isEditing && bedId && record?.date === recordDate ? record.beds[bedId] : undefined;
  const center = getTransferCenterLabel({ receivingCenter, receivingCenterOther });
  const packSummary =
    isOpen &&
    !isEditing &&
    transferPaperworkFeatureEnabled &&
    isTransferPaperworkEnabled(undefined, role)
      ? resolveTransferPaperworkPackSummary(center)
      : undefined;
  const canPrepare = Boolean(patient?.patientName && patchRecord && recordDate);
  const subject = patient ? getTransferPaperworkSubject(patient) : '';
  const paperworkKey = JSON.stringify([recordDate, bedId, subject, packSummary?.id]);
  const paperworkKeyRef = useLatestRef(paperworkKey);
  const openingId = useRef(0);
  const [loadingPaperwork, setLoadingPaperwork] = useState<string>();
  const [openedPaperwork, setOpenedPaperwork] = useState<OpenPaperwork>();
  const activePaperwork =
    openedPaperwork?.visible && openedPaperwork.key === paperworkKey ? openedPaperwork : undefined;
  const storedDraft = packSummary
    ? getPreparedPaperworkForHospital(patient, packSummary.id)
    : undefined;

  const openPaperwork = async () => {
    if (!patient || !packSummary || !recordDate) return;
    const request = ++openingId.current;
    const session = guardAuthoringSession();
    if (!session.isCurrent()) return;
    setLoadingPaperwork(paperworkKey);
    const earlier = await readPreviousTransferPaperwork(
      repository,
      recordDate,
      patient,
      packSummary.id,
      session.isCurrent
    );
    if (request !== openingId.current) return;
    setLoadingPaperwork(undefined);
    if (paperworkKeyRef.current !== paperworkKey || !session.isCurrent()) return;
    const currentPatient = bedId ? recordRef.current?.beds[bedId] : undefined;
    const current = getPreparedPaperworkForHospital(currentPatient, packSummary.id);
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
    handleReceivingCenterChange,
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
        packSummary && openedPaperwork?.key === paperworkKey
          ? preferRecentTransferPaperwork(
              storedDraft,
              preferRecentTransferPaperwork(openedPaperwork.current, openedPaperwork.earlier)
            )
          : undefined;
      onConfirm(
        packSummary && recoveredDraft
          ? {
              ...data,
              preparedPaperwork: { hospitalId: packSummary.id, subject, draft: recoveredDraft },
            }
          : data
      );
    },
    resolveDefaultTime: getTimeRoundedToStep,
  });

  if (activePaperwork && patient && packSummary && bedId && patchRecord) {
    return (
      <React.Suspense fallback={null}>
        <LazyTransferModalPaperworkSession
          center={center}
          patient={patient}
          bedId={bedId}
          recordDate={recordDate}
          subject={subject}
          transferTime={transferTime}
          receivingCenter={receivingCenter}
          receivingCenterOther={receivingCenterOther}
          evacuationMethod={evacuationMethod}
          evacuationMethodOther={evacuationMethodOther}
          transferEscort={transferEscort}
          currentDraft={activePaperwork.current}
          earlierDraft={activePaperwork.earlier}
          recordRef={recordRef}
          patchRecord={patchRecord}
          onDraftSaved={draft =>
            setOpenedPaperwork(current =>
              current?.key === paperworkKey ? { ...current, current: draft } : current
            )
          }
          onClose={() =>
            setOpenedPaperwork(current => (current ? { ...current, visible: false } : current))
          }
        />
      </React.Suspense>
    );
  }

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={closeTransfer}
      onConfirm={submit}
      title={isEditing ? 'Editar Traslado' : 'Confirmar Traslado'}
      icon={<Share2 size={16} />}
      size="xl"
      headerIconColor="text-teal-700"
      bodyClassName="transfer-entry p-4 sm:p-5"
    >
      <div className="space-y-3.5">
        {patient && (
          <p className="break-words text-sm font-semibold text-slate-900">{patient.patientName}</p>
        )}
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <TransferReceivingSection
            receivingCenter={receivingCenter}
            receivingCenterOther={receivingCenterOther}
            receivingCenterError={errors.receivingCenter}
            otherCenterError={errors.otherCenter}
            onReceivingCenterChange={handleReceivingCenterChange}
            onReceivingCenterOtherChange={setReceivingCenterOther}
          />

          <MovementDateTimeField
            containerClassName="transfer-entry-time"
            label={isEditing ? 'Fecha y Hora de Traslado' : 'Hora de Traslado'}
            showDateInput={isEditing}
            dateValue={transferDate}
            timeValue={transferTime}
            minDate={isEditing ? undefined : movementBounds.minDate}
            maxDate={isEditing ? undefined : movementBounds.maxDate}
            nextDay={isEditing ? undefined : movementBounds.nextDay}
            nextDayMaxTime={isEditing ? undefined : movementBounds.nextDayMaxTime}
            timeError={errors.time}
            dateTimeError={errors.dateTime}
            outsideExportDayHint={
              isEditing &&
              recordDate &&
              transferDate &&
              !isDischargeOrTransferIncludedInCensusExportDay(
                { movementDate: transferDate, time: transferTime },
                recordDate
              )
                ? formatMovementOutsideExportDayNotice(recordDate, 'traslado')
                : undefined
            }
            onDateChange={setTransferDate}
            onTimeChange={setTransferTime}
          />
        </div>
        {packSummary && (
          <div>
            <button
              type="button"
              disabled={!canPrepare || loadingPaperwork === paperworkKey}
              onClick={() => void openPaperwork()}
              className="flex min-h-14 w-full items-center gap-3 rounded-lg border border-teal-200 bg-teal-50/60 px-3.5 py-2.5 text-left text-teal-900 transition-colors hover:bg-teal-50 focus-visible:outline-2 focus-visible:outline-teal-700 disabled:opacity-60"
            >
              <ClipboardList size={20} aria-hidden="true" className="shrink-0 text-teal-700" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold">
                  {loadingPaperwork === paperworkKey
                    ? 'Buscando preparación…'
                    : storedDraft
                      ? 'Retomar formularios'
                      : 'Preparar formularios'}
                </span>
                <span className="block text-xs text-teal-800">
                  {packSummary.documentCount}{' '}
                  {packSummary.documentCount === 1 ? 'documento' : 'documentos'}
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
          evacuationMethodError={errors.evacuationMethod}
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
              className="mt-1 min-h-20 w-full rounded-md border border-slate-200 bg-white p-2 text-sm text-slate-700"
              value={diagnosis || ''}
              onChange={event => onUpdate('diagnosis', event.target.value)}
            />
          </label>
        )}
        {!isEditing && hasClinicalCrib && (
          <p className="flex items-start gap-2 rounded-lg border border-teal-200/80 bg-teal-50/50 p-2.5 text-xs text-teal-900">
            <Baby size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-teal-700" />
            <span>
              <strong>Cuna RN detectada.</strong> Se generará un traslado adicional para{' '}
              {clinicalCribName || 'RN'}.
            </span>
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
          {!isEditing && (
            <p className="text-xs text-slate-500">
              Al confirmar se registrará el traslado clínico como egreso de esta cama.
            </p>
          )}
          <div className="ml-auto flex items-center gap-2">
            <button type="button" onClick={closeTransfer} className={buttonClassName('ghost')}>
              Cancelar
            </button>
            <button type="button" onClick={submit} className={buttonClassName('primary')}>
              {isEditing ? 'Guardar Cambios' : 'Confirmar Traslado'}
            </button>
          </div>
        </div>
      </div>
    </BaseModal>
  );
};
