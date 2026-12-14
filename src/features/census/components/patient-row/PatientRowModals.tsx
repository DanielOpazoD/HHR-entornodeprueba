import { LazyExamRequestModal } from '../exam-request/LazyExamRequestModal';
import React, { Suspense, useContext, useEffect, useRef } from 'react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import {
  resolvePatientRowDemographicsBinding,
  resolvePatientRowModalMountState,
} from '@/features/census/controllers/patientRowModalRenderController';
import type { PatientRowModalsProps } from '@/features/census/components/patient-row/patientRowContracts';
import { hasMeaningfulDemographicSubset } from '@/features/census/components/demographics/utils';
import { resolveExamRequestPatientIdentity } from '@/features/census/components/exam-request/examRequestPatientIdentity';
import {
  CensusExamOrderDateContext,
  CensusExamRequestCandidatesContext,
} from '../exam-orders/examOrderContext';
import { openExamOrderRequest } from '../exam-orders/examOrderSelectionStore';

const LazyDemographicsModal = lazyWithRetry(() =>
  import('@/features/census/components/demographics/DemographicsModal').then(module => ({
    default: module.DemographicsModal,
  }))
);

const LazyImagingRequestDialog = lazyWithRetry(() =>
  import('@/features/census/components/imaging-request/ImagingRequestDialog').then(module => ({
    default: module.ImagingRequestDialog,
  }))
);

const LazyPatientHistoryModal = lazyWithRetry(() =>
  import('@/features/census/components/PatientHistoryModal').then(module => ({
    default: module.PatientHistoryModal,
  }))
);

const LazyClinicalDocumentsModal = lazyWithRetry(() =>
  import('@/features/clinical-documents').then(module => ({
    default: module.ClinicalDocumentsModal,
  }))
);

/**
 * The request opens for this row's patient. Inside the census it opens in the census host, where
 * the other patients of the day can join as tabs and the request outlives this row: discharging
 * the patient who opened it leaves the others' orders open. Elsewhere, or for a patient nothing
 * identifies, it stays here for this patient alone.
 */
const RowExamRequestModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  patient: PatientRowModalsProps['data'];
  recordDate: string;
}> = ({ isOpen, onClose, patient, recordDate }) => {
  const candidates = useContext(CensusExamRequestCandidatesContext);
  const censusDate = useContext(CensusExamOrderDateContext);
  const key = resolveExamRequestPatientIdentity(patient);
  const opener = censusDate ? candidates?.find(candidate => candidate.key === key) : undefined;
  const handedOff = useRef(false);
  useEffect(() => {
    if (!isOpen || !opener || !censusDate || handedOff.current) return;
    handedOff.current = true;
    openExamOrderRequest(censusDate, [opener.key], { ...opener, patient });
    onClose();
  }, [isOpen, opener, censusDate, patient, onClose]);
  if (opener) return null;
  return (
    <LazyExamRequestModal
      isOpen={isOpen}
      onClose={onClose}
      patient={patient}
      recordDate={recordDate}
    />
  );
};

export const PatientRowModals: React.FC<PatientRowModalsProps> = props => {
  const {
    bedId,
    data,
    currentDateString,
    isSubRow,
    onCloseDemographics,
    onCloseClinicalDocuments,
    onCloseExamRequest,
    onCloseImagingRequest,
    onCloseHistory,
    onRevertEmptyDemographics,
    canUseArbitraryAdmissionDate = false,
  } = props;
  const maybeRevertEmptyDemographics = React.useCallback(() => {
    if (isSubRow || hasMeaningfulDemographicSubset(data)) {
      return;
    }

    onRevertEmptyDemographics();
  }, [data, isSubRow, onRevertEmptyDemographics]);

  const open = resolvePatientRowModalMountState(props);
  if (!open) return null;
  const demographicsBinding = resolvePatientRowDemographicsBinding(props);
  return (
    <>
      {open.demographics ? (
        <Suspense fallback={null}>
          <LazyDemographicsModal
            key={demographicsBinding.key}
            isOpen
            onClose={onCloseDemographics}
            onCancel={maybeRevertEmptyDemographics}
            onEmptySave={maybeRevertEmptyDemographics}
            data={data}
            onSave={demographicsBinding.onSave}
            bedId={demographicsBinding.targetBedId}
            recordDate={currentDateString}
            isClinicalCribPatient={demographicsBinding.isRnIdentityContext}
            requiresCompleteDemographics={!isSubRow && !hasMeaningfulDemographicSubset(data)}
            canUseArbitraryAdmissionDate={canUseArbitraryAdmissionDate}
          />
        </Suspense>
      ) : null}

      {open.exams && (
        <RowExamRequestModal
          key={bedId}
          isOpen
          onClose={onCloseExamRequest}
          patient={data}
          recordDate={currentDateString}
        />
      )}

      {open.imaging ? (
        <Suspense fallback={null}>
          <LazyImagingRequestDialog isOpen onClose={onCloseImagingRequest} patient={data} />
        </Suspense>
      ) : null}

      {open.documents ? (
        <Suspense fallback={null}>
          <LazyClinicalDocumentsModal
            isOpen
            onClose={onCloseClinicalDocuments}
            patient={data}
            currentDateString={currentDateString}
            bedId={bedId}
          />
        </Suspense>
      ) : null}

      {open.history ? (
        <Suspense fallback={null}>
          <LazyPatientHistoryModal
            isOpen
            onClose={onCloseHistory}
            patientRut={data.rut || ''}
            documentType={data.documentType}
            patientName={data.patientName}
            admissionDate={data.admissionDate}
            throughDate={currentDateString}
          />
        </Suspense>
      ) : null}
    </>
  );
};
