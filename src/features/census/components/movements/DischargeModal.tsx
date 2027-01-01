import React from 'react';
import { LogOut } from 'lucide-react';
import {
  formatMovementOutsideExportDayNotice,
  isDischargeOrTransferIncludedInCensusExportDay,
} from '@/domain/movements/movementExportDatePolicy';
import { getTimeRoundedToStep } from '@/utils/dateRangeUtils';
import { BaseModal } from '@/components/shared/BaseModal';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { DischargeStatusRadioGroup } from '@/features/census/components/movements/discharge/DischargeStatusRadioGroup';
import { DischargeTargetSelector } from '@/features/census/components/movements/discharge/DischargeTargetSelector';
import { DischargeTypeSelector } from '@/features/census/components/movements/discharge/DischargeTypeSelector';
import { MovementDateTimeField } from '@/features/census/components/movements/shared/MovementDateTimeField';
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
      ? formatMovementOutsideExportDayNotice(recordDate, 'egreso')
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

            <MovementDateTimeField
              containerClassName="pt-2"
              label={isEditing ? 'Fecha y Hora de Alta' : 'Hora de Alta'}
              showDateInput={isEditing}
              dateValue={dischargeDate}
              timeValue={dischargeTime}
              minDate={isEditing ? undefined : movementBounds.minDate}
              maxDate={isEditing ? undefined : movementBounds.maxDate}
              nextDay={isEditing ? undefined : movementBounds.nextDay}
              nextDayMaxTime={isEditing ? undefined : movementBounds.nextDayMaxTime}
              timeError={errors.time}
              dateTimeError={errors.dateTime}
              outsideExportDayHint={outsideExportDayHint}
              onDateChange={setDischargeDate}
              onTimeChange={setDischargeTime}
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
              <div className="space-y-4">
                <DischargeStatusRadioGroup
                  inputName="cribStatus"
                  label={`Estado RN (${clinicalCribName || 'Recién Nacido'})`}
                  status={clinicalCribStatus}
                  onChange={onClinicalCribStatusChange}
                />
              </div>
              <MovementDateTimeField
                containerClassName="pt-2"
                label={isEditing ? 'Fecha y Hora de Alta' : 'Hora de Alta'}
                showDateInput={isEditing}
                dateValue={dischargeDate}
                timeValue={dischargeTime}
                minDate={isEditing ? undefined : movementBounds.minDate}
                maxDate={isEditing ? undefined : movementBounds.maxDate}
                nextDay={isEditing ? undefined : movementBounds.nextDay}
                nextDayMaxTime={isEditing ? undefined : movementBounds.nextDayMaxTime}
                timeError={errors.time}
                dateTimeError={errors.dateTime}
                outsideExportDayHint={outsideExportDayHint}
                onDateChange={setDischargeDate}
                onTimeChange={setDischargeTime}
              />
            </div>
          )}

        {!isEditing && showBabyStatus && localTarget === 'both' && onClinicalCribStatusChange && (
          <div className="pt-4 border-t border-slate-100 space-y-3">
            <DischargeStatusRadioGroup
              inputName="cribStatus"
              label={`Estado RN (${clinicalCribName || 'RN'})`}
              status={clinicalCribStatus}
              onChange={onClinicalCribStatusChange}
            />
          </div>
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
