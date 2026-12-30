import type { ClinicalDocumentsWorkspacePatientContract } from '@/features/clinical-documents/contracts/clinicalDocumentsPatientContract';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FileText, Minus } from 'lucide-react';
import { ErrorBoundary } from 'react-error-boundary';

import { BaseModal } from '@/components/shared/BaseModal';
import { MinimizedFormDock } from '@/components/shared/MinimizedFormDock';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { useOptionalUI } from '@/context/UIContext';
import { ClinicalDocumentsWorkspace } from '@/features/clinical-documents/components/ClinicalDocumentsWorkspace';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';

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
  const confirmingCloseRef = useRef(false);
  const [hasUnsaved, setHasUnsaved] = useState(false);
  const [minimized, setMinimized] = useState(false);

  if (useChangedOnRender([isOpen, patient.rut, bedId, initialDocumentId], 'updatesOnly')) {
    setMinimized(false);
    if (!isOpen) {
      setHasUnsaved(false);
    }
  }

  useEffect(() => {
    if (!isOpen) {
      hasUnsavedGuardRef.current = false;
      confirmingCloseRef.current = false;
    }
  }, [isOpen]);

  const isMinimized = isOpen && minimized;

  const handleUnsavedStateChange = useCallback((hasUnsavedOrError: boolean) => {
    hasUnsavedGuardRef.current = hasUnsavedOrError;
    setHasUnsaved(hasUnsavedOrError);
  }, []);

  const handleRequestClose = useCallback(() => {
    if (confirmingCloseRef.current) return;
    if (!hasUnsavedGuardRef.current || !ui?.confirm) {
      setMinimized(false);
      onClose();
      return;
    }

    confirmingCloseRef.current = true;
    setMinimized(false);
    void ui
      .confirm({
        title: 'Cambios sin guardar',
        message:
          'Este documento tiene cambios pendientes o un error al guardar. Si cierras ahora podrías perder tus últimas ediciones.',
        confirmText: 'Cerrar sin guardar',
        cancelText: 'Seguir editando',
        variant: 'danger',
      })
      .then(confirmed => {
        if (confirmed) {
          onClose();
        }
      })
      .finally(() => {
        confirmingCloseRef.current = false;
      });
  }, [onClose, ui]);

  return (
    <>
      <BaseModal
        isOpen={isOpen}
        minimized={isMinimized}
        onClose={handleRequestClose}
        title="Documentos clínicos"
        icon={<FileText size={16} />}
        headerIconColor="text-teal-700"
        size="full"
        dataTestId="clinical-documents-modal"
        className="flex h-[calc(100dvh-2rem)] flex-col xl:max-w-[1500px]"
        bodyClassName="min-h-0 max-h-full flex-1 !overflow-hidden [&>div]:h-full"
        headerActions={
          <div className="flex min-w-0 items-center gap-2">
            <div id={headerActionsId} className="flex min-w-0 items-center gap-3" />
            <button
              type="button"
              onClick={() => setMinimized(true)}
              data-testid="clinical-documents-minimize"
              aria-label="Minimizar documentos clínicos"
              title="Minimizar para seguir trabajando"
              className={buttonClassName('ghost', 'icon', 'shrink-0')}
            >
              <Minus size={16} aria-hidden="true" />
            </button>
          </div>
        }
      >
        <ErrorBoundary
          resetKeys={[patient.rut, bedId, initialDocumentId, isOpen]}
          fallbackRender={({ resetErrorBoundary }) => (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
              <p className="text-sm font-medium text-slate-700">
                No se pudo cargar el espacio de documentos clínicos.
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={resetErrorBoundary}
                  className="rounded-md bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800"
                >
                  Reintentar
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cerrar
                </button>
              </div>
            </div>
          )}
        >
          <ClinicalDocumentsWorkspace
            patient={patient}
            currentDateString={currentDateString}
            bedId={bedId}
            isActive={isOpen}
            isMinimized={isMinimized}
            initialDocumentId={initialDocumentId}
            headerActionsContainerId={headerActionsId}
            onUnsavedStateChange={handleUnsavedStateChange}
          />
        </ErrorBoundary>
      </BaseModal>
      {isMinimized && (
        <MinimizedFormDock
          title="Documentos clínicos"
          subtitle={patient.patientName}
          dirty={hasUnsaved}
          onRestore={() => setMinimized(false)}
          onClose={handleRequestClose}
          testId="clinical-documents-minimized-dock"
        />
      )}
    </>
  );
};

export default ClinicalDocumentsModal;
