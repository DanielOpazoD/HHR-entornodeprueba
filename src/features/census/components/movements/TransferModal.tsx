import React, { useState } from 'react';
import { Baby, ClipboardList, Share2 } from 'lucide-react';
import { getTimeRoundedToStep } from '@/utils/dateUtils';
import { BaseModal } from '@/components/shared/BaseModal';
import { TransferEvacuationSection } from '@/features/census/components/movements/transfer/TransferEvacuationSection';
import { TransferReceivingSection } from '@/features/census/components/movements/transfer/TransferReceivingSection';
import { MovementDateTimeField } from '@/features/census/components/movements/shared/MovementDateTimeField';
import { MovementFinalStateNotice } from '@/features/census/components/movements/shared/MovementFinalStateNotice';
import { useTransferModalForm } from '@/features/census/components/movements/useTransferModalForm';
import type { TransferModalProps } from '@/features/census/types/censusActionModalContracts';
import { useOptionalDailyRecordBeds } from '@/context/DailyRecordContext';
import { getTransferCenterLabel } from '@/features/census/controllers/censusTransfersTableController';
import {
  buildTransferPaperworkDraft,
  getRecordedTransferAssessments,
  getTransferPaperworkSourceValues,
  getTransferPaperworkSubject,
  isTransferPaperworkEnabled,
} from '@/features/census/controllers/transferPaperworkController';
import { resolveTransferPaperworkPack } from '@/features/census/services/transfer-paperwork/catalog';
import type { PreparedTransferPaperwork } from '@/types/movements';
import { TransferPaperworkDialog } from './transfer/TransferPaperworkDialog';

export type { TransferUpdateField } from '@/features/census/types/censusActionModalContracts';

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
  const beds = useOptionalDailyRecordBeds();
  const patient = isOpen && !isEditing && bedId ? beds?.[bedId] : undefined;
  const center = getTransferCenterLabel({ receivingCenter, receivingCenterOther });
  const pack =
    isTransferPaperworkEnabled() && patient?.patientName
      ? resolveTransferPaperworkPack(center)
      : undefined;
  const subject = patient ? getTransferPaperworkSubject(patient) : '';
  const scope = JSON.stringify([recordDate, bedId, pack?.id]);
  const [openedPaperwork, setOpenedPaperwork] = useState<{ scope: string; subject: string }>();
  const [prepared, setPrepared] = useState<{
    scope: string;
    paperwork: PreparedTransferPaperwork;
  }>();
  const activePreparation = prepared?.scope === scope && pack ? prepared.paperwork : undefined;
  const showPaperwork = openedPaperwork?.scope === scope && openedPaperwork.subject === subject;
  const closeTransfer = () => {
    setOpenedPaperwork(undefined);
    setPrepared(undefined);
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
    onConfirm: data =>
      onConfirm(activePreparation ? { ...data, preparedPaperwork: activePreparation } : data),
    resolveDefaultTime: getTimeRoundedToStep,
  });

  if (showPaperwork && patient && pack) {
    const sourceValues = getTransferPaperworkSourceValues(
      {
        patientName: patient.patientName,
        rut: patient.rut,
        originalData: patient,
        clinicalEpisodeId: patient.clinicalEpisodeId,
        diagnosis: patient.pathology,
        time: transferTime,
        receivingCenter,
        receivingCenterOther,
        evacuationMethod,
        evacuationMethodOther,
        transferEscort,
      },
      recordDate
    );
    const previous = activePreparation?.subject === subject ? activePreparation.draft : undefined;
    return (
      <TransferPaperworkDialog
        patientName={patient.patientName}
        hospitalLabel={pack.label}
        documents={pack.documents}
        sourceValues={sourceValues}
        assessments={getRecordedTransferAssessments({ originalData: patient })}
        initialValues={previous?.values || {}}
        saveLabel="Aplicar al traslado"
        saveSuccessMessage="Datos preparados. Se guardarán en el episodio cuando confirmes el traslado."
        onSave={async values => {
          setPrepared({
            scope,
            paperwork: {
              hospitalId: pack.id,
              subject,
              draft: buildTransferPaperworkDraft(
                pack,
                values,
                sourceValues,
                previous,
                new Date().toISOString()
              ),
            },
          });
          return true;
        }}
        onClose={() => setOpenedPaperwork(undefined)}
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
            <div className="space-y-1">
              <button
                type="button"
                onClick={() => setOpenedPaperwork({ scope, subject })}
                className="inline-flex items-center gap-2 rounded border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                <ClipboardList size={16} aria-hidden="true" />
                Preparar formularios
              </button>
              {activePreparation?.subject === subject && (
                <p className="text-xs text-slate-600">
                  Datos preparados para guardar con el traslado.
                </p>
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
