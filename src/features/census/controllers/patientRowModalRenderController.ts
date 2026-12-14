import type { PatientRowModalsProps } from '@/features/census/components/patient-row/patientRowContracts';

type ModalFlags = Pick<
  PatientRowModalsProps,
  | 'showDemographics'
  | 'showClinicalDocuments'
  | 'canOpenClinicalDocuments'
  | 'showExamRequest'
  | 'canOpenExamRequest'
  | 'showImagingRequest'
  | 'canOpenImagingRequest'
  | 'showHistory'
  | 'canOpenHistory'
>;

// Most rows have no modal. Avoid building a model for those rows.
export const resolvePatientRowModalMountState = (props: ModalFlags) => {
  const demographics = props.showDemographics;
  const documents = props.showClinicalDocuments && props.canOpenClinicalDocuments;
  const exams = props.showExamRequest && props.canOpenExamRequest;
  const imaging = props.showImagingRequest && props.canOpenImagingRequest;
  const history = props.showHistory && props.canOpenHistory;
  if (!(demographics || documents || exams || imaging || history)) return null;
  return { demographics, documents, exams, imaging, history };
};

export const resolvePatientRowDemographicsBinding = ({
  bedId,
  isSubRow,
  data,
  onSaveDemographics,
  onSaveCribDemographics,
}: Pick<
  PatientRowModalsProps,
  'bedId' | 'isSubRow' | 'data' | 'onSaveDemographics' | 'onSaveCribDemographics'
>) => {
  const targetBedId = isSubRow ? bedId + '-cuna' : bedId;
  const isRnIdentityContext = isSubRow || data.bedMode === 'Cuna';
  return {
    targetBedId,
    isRnIdentityContext,
    onSave: isSubRow ? onSaveCribDemographics : onSaveDemographics,
    // Temporary identity edits must not remount the open form.
    key: 'demographics-' + targetBedId + '-open-' + (isRnIdentityContext ? 'rn' : 'standard'),
  };
};
