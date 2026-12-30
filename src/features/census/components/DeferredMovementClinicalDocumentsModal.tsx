import React, { Suspense } from 'react';
import { createPortal } from 'react-dom';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import type { PatientData } from '@/types/domain/patient';

const LazyClinicalDocumentsModal = lazyWithRetry(() =>
  import('@/features/clinical-documents').then(module => ({
    default: module.ClinicalDocumentsModal,
  }))
);

interface DeferredMovementClinicalDocumentsModalProps {
  isOpen: boolean;
  onClose: () => void;
  patient: PatientData;
  currentDateString: string;
  bedId: string;
}

export const DeferredMovementClinicalDocumentsModal: React.FC<
  DeferredMovementClinicalDocumentsModalProps
> = ({ isOpen, onClose, patient, currentDateString, bedId }) => {
  if (!isOpen) return null;
  return createPortal(
    <Suspense fallback={null}>
      <LazyClinicalDocumentsModal
        isOpen={isOpen}
        onClose={onClose}
        patient={patient}
        currentDateString={currentDateString}
        bedId={bedId}
      />
    </Suspense>,
    document.body
  );
};
