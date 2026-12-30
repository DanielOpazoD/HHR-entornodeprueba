import React from 'react';
import { LogOut } from 'lucide-react';
import { isDischargeOrTransferIncludedInCensusExportDay } from '@/domain/movements/movementExportDatePolicy';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import { getTimeRoundedToStep } from '@/utils/dateRangeUtils';
import { BaseModal } from '@/components/shared/BaseModal';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { ClinicalCribStatusSection } from '@/features/census/components/movements/discharge/ClinicalCribStatusSection';
import { DischargeStatusRadioGroup } from '@/features/census/components/movements/discharge/DischargeStatusRadioGroup';
import { DischargeTargetSelector } from '@/features/census/components/movements/discharge/DischargeTargetSelector';
import { DischargeTimeField } from '@/features/census/components/movements/discharge/DischargeTimeField';
import { DischargeTypeSelector } from '@/features/census/components/movements/discharge/DischargeTypeSelector';
import type { DischargeTarget } from '@/types/movements';
import {
  shouldShowBabyStatus,
  shouldShowMotherStatus,
} from '@/features/census/controllers/dischargeModalController';
import { useDischargeModalForm } from '@/features/census/components/movements/useDischargeModalForm';
import type { DischargeModalProps } from '@/features/census/types/censusActionModalContracts';

export const DischargeModal: React.FC<DischargeModalProps> = ({
  isOpen,
  isEditing,
  status,
  onStatusChange,
  onClose,
  onConfirm,
  hasClinicalCrib,
  clinicalCribName,
  clinicalCribStatus,
  onClinicalCribStatusChange,
  dischargeTarget = 'both',
  onDischargeTargetChange,
  initialType,
  initialOtherDetails,
  initialTime,
  initialMovementDate,
  diagnosis: initialDiagnosis,
  recordDate = '',
}) => {
  const {
    dischargeType,
    otherDetails,
    dischargeDate,
    dischargeTime,
    movementBounds,
    localTarget,
    diagnosis,
    errors,
    setDischargeType,
    setOtherDetails,
    setDischargeDate,
    setDischargeTime,
    setLocalTarget,
    setDiagnosis,
    submit,
  } = useDischargeModalForm({
    isOpen,
    status,
    recordDate,
    includeMovementDate: isEditing,
    initialMovementDate,
    initialType,
    initialOtherDetails,
    initialTime,
    dischargeTarget,
    initialDiagnosis,
    hasClinicalCrib,
    resolveDefaultTime: getTimeRoundedToStep,
    onConfirm,
  });

  const handleTargetChange = (target: DischargeTarget) => {
    setLocalTarget(target);
    onDischargeTargetChange?.(target);
  };

  const showMotherStatus = shouldShowMotherStatus(localTarget);
  const showBabyStatus = shouldShowBabyStatus(localTarget, hasClinicalCrib);
  const outsideExportDayHint =
    isEditing &&
    recordDate &&
    dischargeDate &&
    !isDischargeOrTransferIncludedInCensusExportDay(
      { movementDate: dischargeDate, time: dischargeTime },
      recordDate
    )
      ? `Fecha distinta al censo (${formatDateDDMMYYYY(recordDate)}): este egreso no aparecerá en el Excel del día.`
      : undefined;

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      onConfirm={submit}
      title={isEditing ? 'Editar Alta Médica' : 'Confirmar Alta Médica'}
      icon={<LogOut size={16} />}
      size="md"
      headerIconColor="text-teal-700"
    >
      <div className="space-y-4">
        {!isEditing && hasClinicalCrib && onDischargeTargetChange && (
          <DischargeTargetSelector target={localTarget} onChange={handleTargetChange} />
        )}

        {showMotherStatus && (
          <div className="space-y-3.5">
            <DischargeStatusRadioGroup
              inputName="status"
              label={`Estado ${localTarget === 'both' ? 'Madre / Paciente' : 'Paciente'}`}
              status={status}
              onChange={onStatusChange}
            />

            {status === 'Vivo' && (
              <DischargeTypeSelector
                selectedType={dischargeType}
                otherDetails={otherDetails}
                otherError={errors.other}
                onTypeChange={setDischargeType}
                onOtherDetailsChange={setOtherDetails}
              />
            )}

            <DischargeTimeField
              showDateInput={isEditing}
              dateValue={dischargeDate}
              value={dischargeTime}
              minDate={isEditing ? undefined : movementBounds.minDate}
              maxDate={isEditing ? undefined : movementBounds.maxDate}
              nextDay={isEditing ? undefined : movementBounds.nextDay}
              nextDayMaxTime={isEditing ? undefined : movementBounds.nextDayMaxTime}
              timeError={errors.time}
              dateTimeError={errors.dateTime}
              outsideExportDayHint={outsideExportDayHint}
              onDateChange={setDischargeDate}
              onChange={setDischargeTime}
            />

            {isEditing && (
              <label className="block text-xs font-medium text-slate-600">
                Diagnóstico de egreso
                <textarea
                  className="mt-1 min-h-20 w-full rounded-md border border-slate-200 bg-white p-2 text-sm text-slate-700"
                  value={diagnosis}
                  onChange={event => setDiagnosis(event.target.value)}
                />
              </label>
            )}
          </div>
        )}

        {localTarget === 'baby' &&
          !showMotherStatus &&
          hasClinicalCrib &&
          onClinicalCribStatusChange && (
            <div className="space-y-4">
              <ClinicalCribStatusSection
                clinicalCribName={clinicalCribName}
                clinicalCribStatus={clinicalCribStatus}
                onClinicalCribStatusChange={onClinicalCribStatusChange}
              />
              <DischargeTimeField
                showDateInput={isEditing}
                dateValue={dischargeDate}
                value={dischargeTime}
                minDate={isEditing ? undefined : movementBounds.minDate}
                maxDate={isEditing ? undefined : movementBounds.maxDate}
                nextDay={isEditing ? undefined : movementBounds.nextDay}
                nextDayMaxTime={isEditing ? undefined : movementBounds.nextDayMaxTime}
                timeError={errors.time}
                dateTimeError={errors.dateTime}
                outsideExportDayHint={outsideExportDayHint}
                onDateChange={setDischargeDate}
                onChange={setDischargeTime}
              />
            </div>
          )}

        {!isEditing && showBabyStatus && localTarget === 'both' && onClinicalCribStatusChange && (
          <ClinicalCribStatusSection
            withTopBorder={true}
            clinicalCribName={clinicalCribName || 'RN'}
            clinicalCribStatus={clinicalCribStatus}
            onClinicalCribStatusChange={onClinicalCribStatusChange}
          />
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
          <span className="text-xs text-slate-500">
            {!isEditing ? 'Se registrará el egreso y se actualizará la cama.' : ''}
          </span>
          <div className="ml-auto flex items-center gap-2">
            <button type="button" onClick={onClose} className={buttonClassName('ghost')}>
              Cancelar
            </button>
            <button type="button" onClick={submit} className={buttonClassName('primary')}>
              {isEditing ? 'Guardar Cambios' : 'Confirmar Alta'}
            </button>
          </div>
        </div>
      </div>
    </BaseModal>
  );
};
