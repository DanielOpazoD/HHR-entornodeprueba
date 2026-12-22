import type {
  PatientActionMenuIndicators,
  PatientRowProps,
} from '@/features/census/components/patient-row/patientRowContracts';
import type {
  PatientRowBindings,
  PatientRowRuntime,
} from '@/features/census/components/patient-row/patientRowRuntimeContracts';
import { resolvePatientRowCapabilities } from '@/features/census/controllers/patientRowCapabilitiesController';
import { resolvePatientRowIndicators } from '@/features/census/controllers/patientRowIndicatorsController';
import { buildPatientMainRowViewState } from '@/features/census/controllers/patientRowMainViewController';
import { canSetArbitraryAdmissionDate } from '@/shared/access/operationalAccessPolicy';

type PatientRowBindingsInput = Omit<PatientRowProps, 'onAction' | 'getRecordLastUpdated'> & {
  indicators?: PatientActionMenuIndicators;
  runtime: PatientRowRuntime;
};

export const buildPatientRowBindings = (input: PatientRowBindingsInput): PatientRowBindings => {
  const {
    bed,
    bedType,
    data,
    currentDateString,
    readOnly = false,
    clinicalEditingDisabled = false,
    actionMenuAlign = 'top',
    isSubRow = false,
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

  const sharedRowProps = {
    data,
    currentDateString,
    readOnly,
    clinicalEditingDisabled,
    accessProfile,
    style,
    onOpenDemographics: runtime.uiState.openDemographics,
    onOpenHistory: runtime.uiState.openHistory,
  };

  return {
    mainRowProps: {
      ...sharedRowProps,
      bed,
      bedType,
      actionMenuAlign,
      isBlocked: runtime.rowState.isBlocked,
      isEmpty: runtime.rowState.isEmpty,
      hasCompanion: runtime.rowState.hasCompanion,
      hasClinicalCrib: runtime.rowState.hasClinicalCrib,
      isCunaMode: runtime.rowState.isCunaMode,
      indicators: resolvedIndicators,
      mainRowViewState,
      onAction: runtime.handleAction,
      onOpenClinicalDocuments: runtime.uiState.openClinicalDocuments,
      onOpenExamRequest: runtime.uiState.openExamRequest,
      onOpenImagingRequest: runtime.uiState.openImagingRequest,
      onToggleMode: runtime.bedConfigActions.toggleBedMode,
      onToggleCompanion: runtime.bedConfigActions.toggleCompanionCrib,
      onToggleClinicalCrib: runtime.bedConfigActions.toggleClinicalCrib,
      onToggleBedType: runtime.bedTypeToggles.onToggleBedType,
      onUpdateClinicalCrib: runtime.bedTypeToggles.onUpdateClinicalCrib,
      onUpdateBlockedReason: runtime.bedTypeToggles.onUpdateBlockedReason,
      onUnblockBed: runtime.bedTypeToggles.onUnblockBed,
      onChange: runtime.handlers.mainInputChangeHandlers,
    },
    subRowProps: {
      ...sharedRowProps,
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
