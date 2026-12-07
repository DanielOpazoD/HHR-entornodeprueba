import type { PatientData } from '@/types/domain/patient';
import type { BedDefinition, BedType } from '@/types/domain/beds';
import type { UserRole } from '@/types/authRoleTypes';
import type {
  PatientActionMenuIndicators,
  RowMenuAlign,
} from '@/features/census/components/patient-row/patientRowContracts';
import type {
  PatientRowBindings,
  PatientRowRuntime,
} from '@/features/census/components/patient-row/patientRowRuntimeContracts';
import type { CensusAccessProfile } from '@/shared/access/censusAccessProfile';
import { resolvePatientRowCapabilities } from '@/features/census/controllers/patientRowCapabilitiesController';
import { resolvePatientRowIndicators } from '@/features/census/controllers/patientRowIndicatorsController';
import { buildPatientMainRowViewState } from '@/features/census/controllers/patientRowMainViewController';
import { canSetArbitraryAdmissionDate } from '@/shared/access/operationalAccessPolicy';

export interface PatientRowBindingsInput {
  bed: BedDefinition;
  bedType: BedType;
  data: PatientData;
  currentDateString: string;
  readOnly: boolean;
  clinicalEditingDisabled?: boolean;
  actionMenuAlign: RowMenuAlign;
  isSubRow: boolean;
  role?: UserRole;
  accessProfile?: CensusAccessProfile;
  indicators?: PatientActionMenuIndicators;
  style?: React.CSSProperties;
}

export const buildPatientRowBindings = (
  input: PatientRowBindingsInput & { runtime: PatientRowRuntime }
): PatientRowBindings => {
  const {
    bed,
    bedType,
    data,
    currentDateString,
    readOnly,
    clinicalEditingDisabled = false,
    actionMenuAlign,
    isSubRow,
    role,
    accessProfile,
    style,
    runtime,
  } = input;

  const capabilities = resolvePatientRowCapabilities({
    role,
    patient: data,
    isBlocked: runtime.rowState.isBlocked,
    isEmpty: runtime.rowState.isEmpty,
    accessProfile,
  });

  const resolvedIndicators = resolvePatientRowIndicators({
    indicators: input.indicators,
    canShowClinicalDocumentIndicator: capabilities.canShowClinicalDocumentIndicator,
  });

  const mainRowViewState = buildPatientMainRowViewState({
    bedId: bed.id,
    readOnly: readOnly || clinicalEditingDisabled,
    isEmpty: runtime.rowState.isEmpty,
    isBlocked: runtime.rowState.isBlocked,
    capabilities,
    isUpc: data.isUPC,
    patientName: data.patientName,
  });

  return {
    mainRowProps: {
      bed,
      bedType,
      data,
      currentDateString,
      style,
      readOnly,
      clinicalEditingDisabled,
      actionMenuAlign,
      accessProfile,
      isBlocked: runtime.rowState.isBlocked,
      isEmpty: runtime.rowState.isEmpty,
      hasCompanion: runtime.rowState.hasCompanion,
      hasClinicalCrib: runtime.rowState.hasClinicalCrib,
      isCunaMode: runtime.rowState.isCunaMode,
      indicators: resolvedIndicators,
      mainRowViewState,
      onAction: runtime.handleAction,
      onOpenDemographics: runtime.uiState.openDemographics,
      onOpenClinicalDocuments: runtime.uiState.openClinicalDocuments,
      onOpenExamRequest: runtime.uiState.openExamRequest,
      onOpenImagingRequest: runtime.uiState.openImagingRequest,
      onOpenHistory: runtime.uiState.openHistory,
      onToggleMode: runtime.bedConfigActions.toggleBedMode,
      onToggleCompanion: runtime.bedConfigActions.toggleCompanionCrib,
      onToggleClinicalCrib: runtime.bedConfigActions.toggleClinicalCrib,
      onToggleBedType: runtime.bedTypeToggles.onToggleBedType,
      onUpdateClinicalCrib: runtime.bedTypeToggles.onUpdateClinicalCrib,
      onChange: runtime.handlers.mainInputChangeHandlers,
    },
    subRowProps: {
      data,
      currentDateString,
      readOnly,
      clinicalEditingDisabled,
      accessProfile,
      style,
      onOpenDemographics: runtime.uiState.openDemographics,
      onOpenHistory: runtime.uiState.openHistory,
      onRemoveClinicalCrib: runtime.bedConfigActions.removeClinicalCrib,
      onChange: runtime.handlers.cribInputChangeHandlers,
    },
    modalsProps: {
      bedId: bed.id,
      data,
      currentDateString,
      isSubRow,
      showDemographics: runtime.uiState.showDemographics,
      showClinicalDocuments: runtime.uiState.showClinicalDocuments,
      canOpenClinicalDocuments: capabilities.canOpenClinicalDocuments,
      showExamRequest: runtime.uiState.showExamRequest,
      canOpenExamRequest: capabilities.canOpenExamRequest,
      showImagingRequest: runtime.uiState.showImagingRequest,
      canOpenImagingRequest: capabilities.canOpenImagingRequest,
      showHistory: runtime.uiState.showHistory,
      canOpenHistory: capabilities.canOpenHistory,
      onCloseDemographics: runtime.uiState.closeDemographics,
      onCloseClinicalDocuments: runtime.uiState.closeClinicalDocuments,
      onCloseExamRequest: runtime.uiState.closeExamRequest,
      onCloseImagingRequest: runtime.uiState.closeImagingRequest,
      onCloseHistory: runtime.uiState.closeHistory,
      onSaveDemographics: runtime.modalSavers.onSaveDemographics,
      onSaveCribDemographics: runtime.modalSavers.onSaveCribDemographics,
      onRevertEmptyDemographics: runtime.modalSavers.onRevertEmptyDemographics,
      canUseArbitraryAdmissionDate: canSetArbitraryAdmissionDate(role),
    },
  };
};
