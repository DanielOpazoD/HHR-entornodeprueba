import React from 'react';
import { Check, ClipboardPaste, User } from 'lucide-react';
import { BaseModal, ModalFooter } from '@/components/shared/BaseModal';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { DemographicsModalProps } from './types';
import { useDemographicsLogic } from './useDemographicsLogic';
import { DemographicsHeader } from './DemographicsHeader';
import { DemographicsPersonalSection } from './DemographicsPersonalSection';
import { DemographicsOriginSection } from './DemographicsOriginSection';

export type { DemographicSubset } from './types';

export const DemographicsModal: React.FC<DemographicsModalProps> = props => {
  const {
    isOpen,
    onClose,
    onCancel,
    data,
    bedId,
    recordDate,
    isClinicalCribPatient = false,
    requiresCompleteDemographics = false,
    canUseArbitraryAdmissionDate = false,
    onImportEloisaCode,
  } = props;
  const {
    localData,
    setLocalData,
    error,
    setError,
    isProvisionalRnMode,
    displayName,
    displayRut,
    handleSave,
    missingFields,
    requiredCompletionMessage,
  } = useDemographicsLogic(props);
  const handleCancel = React.useCallback(() => {
    onCancel?.();
    onClose();
  }, [onCancel, onClose]);

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={handleCancel}
      title="Datos Demográficos"
      icon={<User size={18} />}
      size="2xl"
      headerIconColor="text-teal-700"
      variant="white"
      closeOnBackdrop={false}
      bodyClassName="p-4 space-y-3 max-h-[86vh] overflow-y-auto"
    >
      <div className="space-y-3">
        <DemographicsHeader
          bedId={bedId}
          displayName={displayName}
          displayRut={displayRut}
          age={data.age}
          isClinicalCribPatient={isClinicalCribPatient}
          localData={localData}
          setLocalData={setLocalData}
        />

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <DemographicsPersonalSection
            localData={localData}
            setLocalData={setLocalData}
            isProvisionalRnMode={isProvisionalRnMode}
            error={error}
            setError={setError}
            missingRequiredFields={missingFields}
          />
          <DemographicsOriginSection
            localData={localData}
            setLocalData={setLocalData}
            recordDate={recordDate}
            canUseArbitraryAdmissionDate={canUseArbitraryAdmissionDate}
            missingRequiredFields={missingFields}
          />
        </div>

        <div className="sticky bottom-0 bg-white pt-2 mt-1">
          {missingFields.length > 0 ? (
            <div
              role="status"
              aria-live="polite"
              className="mb-1.5 flex items-center justify-end gap-2 text-xs font-semibold text-slate-600"
            >
              <span>Campos obligatorios pendientes</span>
              <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-slate-600">
                {requiredCompletionMessage}
              </span>
            </div>
          ) : null}

          <ModalFooter
            onCancel={handleCancel}
            start={
              requiresCompleteDemographics && onImportEloisaCode ? (
                <button
                  type="button"
                  onClick={onImportEloisaCode}
                  className={buttonClassName('outline', 'md')}
                >
                  <ClipboardPaste size={15} aria-hidden="true" />
                  Importar código de Eloísa
                </button>
              ) : undefined
            }
          >
            <button
              type="button"
              onClick={handleSave}
              disabled={missingFields.length > 0}
              className={buttonClassName('primary')}
            >
              <Check size={15} aria-hidden="true" />
              Guardar Cambios
            </button>
          </ModalFooter>
        </div>
      </div>
    </BaseModal>
  );
};
