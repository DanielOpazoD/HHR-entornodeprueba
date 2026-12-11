import React from 'react';
import { LogOut } from 'lucide-react';
import { getTimeRoundedToStep } from '@/utils/dateRangeUtils';
import { BaseModal } from '@/components/shared/BaseModal';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { ClinicalCribStatusSection } from '@/features/census/components/movements/discharge/ClinicalCribStatusSection';
import { DischargeStatusRadioGroup } from '@/features/census/components/movements/discharge/DischargeStatusRadioGroup';
import { DischargeTargetSelector } from '@/features/census/components/movements/discharge/DischargeTargetSelector';
import { DischargeTimeField } from '@/features/census/components/movements/discharge/DischargeTimeField';
import { DischargeTypeSelector } from '@/features/census/components/movements/discharge/DischargeTypeSelector';
import { MovementFinalStateNotice } from '@/features/census/components/movements/shared/MovementFinalStateNotice';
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

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title={isEditing ? 'Editar Alta Médica' : 'Confirmar Alta Médica'}
      icon={<LogOut size={16} />}
      size="md"
      headerIconColor="text-teal-700"
      variant="white"
    >
      <div className="space-y-5">
        {!isEditing && (
          <MovementFinalStateNotice tone="emerald">
            Se registrará el egreso en el censo y se actualizará la disponibilidad asociada.
          </MovementFinalStateNotice>
        )}

        {!isEditing && hasClinicalCrib && onDischargeTargetChange && (
          <DischargeTargetSelector target={localTarget} onChange={handleTargetChange} />
        )}

        {showMotherStatus && (
          <div className="space-y-4">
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
              minDate={movementBounds.minDate}
              maxDate={movementBounds.maxDate}
              nextDay={movementBounds.nextDay}
              nextDayMaxTime={movementBounds.nextDayMaxTime}
              timeError={errors.time}
              dateTimeError={errors.dateTime}
              onDateChange={setDischargeDate}
              onChange={setDischargeTime}
            />

            {isEditing && (
              <label className="block text-xs font-medium text-slate-600">
                Diagnóstico de egreso
                <textarea
                  className="mt-1 min-h-20 w-full rounded-md border border-slate-200 bg-white p-2 text-sm text-slate-700 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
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
                minDate={movementBounds.minDate}
                maxDate={movementBounds.maxDate}
                nextDay={movementBounds.nextDay}
                nextDayMaxTime={movementBounds.nextDayMaxTime}
                timeError={errors.time}
                dateTimeError={errors.dateTime}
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

        <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
          <button type="button" onClick={onClose} className={buttonClassName('ghost')}>
            Cancelar
          </button>
          <button type="button" onClick={submit} className={buttonClassName('primary')}>
            {isEditing ? 'Guardar Cambios' : 'Confirmar Alta'}
          </button>
        </div>
      </div>
    </BaseModal>
  );
};
