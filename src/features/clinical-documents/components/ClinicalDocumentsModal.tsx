import type { ClinicalDocumentsWorkspacePatientContract } from '@/features/clinical-documents/contracts/clinicalDocumentsPatientContract';

import React, { useCallback, useRef } from 'react';
import { FileText } from 'lucide-react';

import { BaseModal } from '@/components/shared/BaseModal';
import { useOptionalUI } from '@/context/UIContext';
import { ClinicalDocumentsWorkspace } from '@/features/clinical-documents/components/ClinicalDocumentsWorkspace';

interface ClinicalDocumentsModalProps {
  isOpen: boolean;
  onClose: () => void;
  patient: ClinicalDocumentsWorkspacePatientContract;
  currentDateString: string;
  bedId: string;
  initialDocumentId?: string | null;
}

export const ClinicalDocumentsModal: React.FC<ClinicalDocumentsModalProps> = ({
  isOpen,
  onClose,
  patient,
  currentDateString,
  bedId,
  initialDocumentId,
}) => {
  const headerActionsId = React.useId();
  const ui = useOptionalUI();
  const hasUnsavedGuardRef = useRef(false);
  const handleUnsavedStateChange = useCallback((hasUnsavedOrError: boolean) => {
    hasUnsavedGuardRef.current = hasUnsavedOrError;
  }, []);

  const handleRequestClose = useCallback(() => {
    if (!hasUnsavedGuardRef.current || !ui?.confirm) {
      onClose();
      return;
    }

    void ui
      .confirm({
        title: 'Cambios sin guardar',
        message:
          'Este documento tiene cambios pendientes o un error al guardar. Si cierras ahora podrías perder tus últimas ediciones.',
        confirmText: 'Cerrar sin guardar',
        cancelText: 'Seguir editando',
        variant: 'warning',
      })
      .then(confirmed => {
        if (confirmed) {
          onClose();
        }
      });
  }, [onClose, ui]);

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={handleRequestClose}
      title={
        <span className="block text-base font-bold text-slate-800 leading-tight">
          Documentos Clínicos
        </span>
      }
      icon={<FileText size={18} className="text-medical-600" />}
      size="full"
      className="max-w-[96vw] max-h-[98vh] xl:max-w-[1500px]"
      variant="white"
      bodyClassName="p-0"
      scrollableBody={false}
      headerActions={
        <div
          id={headerActionsId}
          className="flex min-h-[60px] min-w-0 flex-1 items-center justify-end overflow-x-auto overflow-y-visible sm:justify-center"
        />
      }
    >
      <ClinicalDocumentsWorkspace
        patient={patient}
        currentDateString={currentDateString}
        bedId={bedId}
        isActive={isOpen}
        initialDocumentId={initialDocumentId}
        headerActionsContainerId={headerActionsId}
        onUnsavedStateChange={handleUnsavedStateChange}
      />
    </BaseModal>
  );
};

export default ClinicalDocumentsModal;
