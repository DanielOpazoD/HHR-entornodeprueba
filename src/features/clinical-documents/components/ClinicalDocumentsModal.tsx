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
      title="Documentos clínicos"
      icon={<FileText size={16} />}
      headerIconColor="text-teal-700"
      size="full"
      className="flex h-[calc(100dvh-2rem)] flex-col xl:max-w-[1500px]"
      variant="white"
      bodyClassName="min-h-0 max-h-full flex-1 !overflow-hidden [&>div]:h-full"
      headerActions={<div id={headerActionsId} className="flex min-w-0 items-center gap-3" />}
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
