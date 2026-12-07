import { useCallback, useMemo, useState } from 'react';

type PatientRowModalKind =
  'demographics' | 'clinicalDocuments' | 'examRequest' | 'imagingRequest' | 'history' | null;

type PatientRowModalName = Exclude<PatientRowModalKind, null>;

export interface PatientRowUiState {
  showDemographics: boolean;
  showClinicalDocuments: boolean;
  showExamRequest: boolean;
  showImagingRequest: boolean;
  showHistory: boolean;
  openDemographics: () => void;
  closeDemographics: () => void;
  openClinicalDocuments: () => void;
  closeClinicalDocuments: () => void;
  openExamRequest: () => void;
  closeExamRequest: () => void;
  openImagingRequest: () => void;
  closeImagingRequest: () => void;
  openHistory: () => void;
  closeHistory: () => void;
}

export const usePatientRowUiState = (): PatientRowUiState => {
  const [activeModal, setActiveModal] = useState<PatientRowModalKind>(null);

  const openModal = useCallback((modal: PatientRowModalName) => {
    setActiveModal(modal);
  }, []);

  const closeModal = useCallback((modal: PatientRowModalName) => {
    setActiveModal(current => (current === modal ? null : current));
  }, []);

  return useMemo(
    () => ({
      showDemographics: activeModal === 'demographics',
      showClinicalDocuments: activeModal === 'clinicalDocuments',
      showExamRequest: activeModal === 'examRequest',
      showImagingRequest: activeModal === 'imagingRequest',
      showHistory: activeModal === 'history',
      openDemographics: () => openModal('demographics'),
      closeDemographics: () => closeModal('demographics'),
      openClinicalDocuments: () => openModal('clinicalDocuments'),
      closeClinicalDocuments: () => closeModal('clinicalDocuments'),
      openExamRequest: () => openModal('examRequest'),
      closeExamRequest: () => closeModal('examRequest'),
      openImagingRequest: () => openModal('imagingRequest'),
      closeImagingRequest: () => closeModal('imagingRequest'),
      openHistory: () => openModal('history'),
      closeHistory: () => closeModal('history'),
    }),
    [activeModal, closeModal, openModal]
  );
};
