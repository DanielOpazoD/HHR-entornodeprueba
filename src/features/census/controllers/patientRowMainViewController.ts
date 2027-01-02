import clsx from 'clsx';
import type { UserRole } from '@/types/authRoleTypes';
import type { CensusAccessProfile } from '@/shared/access/censusAccessProfile';
import {
  canOpenClinicalDocumentsFromCensus,
  canViewPatientHistoryFromRestrictedProfiles,
} from '@/shared/access/operationalAccessPolicy';
import type {
  PatientRowModalsProps,
  PatientRowStateContract,
} from '@/features/census/components/patient-row/patientRowContracts';
import { hasMeaningfulPatientIdentity } from '@/utils/patientDocumentIdentity';

interface ResolvePatientRowCapabilitiesParams {
  role?: UserRole;
  patient: {
    patientName?: string;
    rut?: string;
  } | null;
  isBlocked: boolean;
  isEmpty: boolean;
  accessProfile?: CensusAccessProfile;
}

export interface PatientRowCapabilities {
  canOpenClinicalDocuments: boolean;
  canOpenExamRequest: boolean;
  canOpenImagingRequest: boolean;
  canOpenHistory: boolean;
  canShowClinicalDocumentIndicator: boolean;
}

const resolvePatientIdentityFlags = (patient: ResolvePatientRowCapabilitiesParams['patient']) => ({
  hasPatientName: Boolean(patient?.patientName?.trim()),
  hasRut: Boolean(patient?.rut?.trim()),
});

export const resolvePatientRowCapabilities = ({
  role,
  patient,
  isBlocked,
  isEmpty,
  accessProfile = 'default',
}: ResolvePatientRowCapabilitiesParams): PatientRowCapabilities => {
  const { hasPatientName, hasRut } = resolvePatientIdentityFlags(patient);
  const canReadClinical = canOpenClinicalDocumentsFromCensus({
    role,
    isBlocked,
    isEmpty,
    hasPatientName,
  });

  return {
    canOpenClinicalDocuments: canReadClinical,
    canOpenExamRequest: hasPatientName,
    canOpenImagingRequest: hasPatientName,
    canOpenHistory: canViewPatientHistoryFromRestrictedProfiles({
      accessProfile,
      hasRut,
    }),
    canShowClinicalDocumentIndicator: canReadClinical,
  };
};

export interface PatientRowDerivedState {
  isCunaMode: boolean;
  hasCompanion: boolean;
  hasClinicalCrib: boolean;
  isBlocked: boolean;
  isEmpty: boolean;
}

export const derivePatientRowState = (
  data: PatientRowStateContract | null | undefined
): PatientRowDerivedState => ({
  isCunaMode: data?.bedMode === 'Cuna',
  hasCompanion: data?.hasCompanionCrib || false,
  hasClinicalCrib: !!(data?.clinicalCrib && data.clinicalCrib.bedMode),
  isBlocked: data?.isBlocked || false,
  isEmpty: !hasMeaningfulPatientIdentity(data),
});

interface ResolveBedTypeToggleVisibilityParams {
  bedId: string;
  readOnly: boolean;
  isEmpty: boolean;
}

export const shouldShowBedTypeToggle = ({
  bedId,
  readOnly,
  isEmpty,
}: ResolveBedTypeToggleVisibilityParams): boolean => !readOnly && !isEmpty && bedId.startsWith('R');

interface ResolvePatientMainRowClassNameParams {
  bedId?: string;
  isBlocked: boolean;
  isUpc?: boolean;
  patientName?: string;
}

export const resolvePatientMainRowClassName = ({
  isBlocked,
  patientName,
}: ResolvePatientMainRowClassNameParams): string =>
  clsx(
    'group/row relative border-b border-slate-100/90 transition-colors duration-150',
    'hover:bg-slate-50/80',
    isBlocked ? 'bg-slate-50/50' : 'bg-white',
    'text-[12px] leading-tight',
    patientName?.trim() === '' && 'animate-slide-fade-in'
  );

export const resolvePatientMainRowActionsAvailability = (
  capabilities: PatientRowCapabilities
): PatientMainRowViewState['rowActionsAvailability'] => ({
  canOpenClinicalDocuments: capabilities.canOpenClinicalDocuments,
  canOpenExamRequest: capabilities.canOpenExamRequest,
  canOpenImagingRequest: capabilities.canOpenImagingRequest,
  canOpenHistory: capabilities.canOpenHistory,
  canShowClinicalDocumentIndicator: capabilities.canShowClinicalDocumentIndicator,
});

interface BuildPatientMainRowViewStateParams {
  bedId: string;
  readOnly: boolean;
  isEmpty: boolean;
  isBlocked: boolean;
  capabilities: PatientRowCapabilities;
  isUpc?: boolean;
  patientName?: string;
}

export interface PatientMainRowViewState {
  canToggleBedType: boolean;
  rowClassName: string;
  rowActionsAvailability: {
    canOpenClinicalDocuments: boolean;
    canOpenExamRequest: boolean;
    canOpenImagingRequest: boolean;
    canOpenHistory: boolean;
    canShowClinicalDocumentIndicator: boolean;
  };
  showBlockedContent: boolean;
}

export const buildPatientMainRowViewState = ({
  bedId,
  readOnly,
  isEmpty,
  isBlocked,
  capabilities,
  patientName,
}: BuildPatientMainRowViewStateParams): PatientMainRowViewState => ({
  canToggleBedType: shouldShowBedTypeToggle({ bedId, readOnly, isEmpty }),
  rowClassName: resolvePatientMainRowClassName({ isBlocked, patientName }),
  rowActionsAvailability: resolvePatientMainRowActionsAvailability(capabilities),
  showBlockedContent: isBlocked,
});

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
