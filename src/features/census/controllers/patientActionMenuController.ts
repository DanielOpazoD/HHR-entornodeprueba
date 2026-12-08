import {
  CLINICAL_ACTIONS,
  getVisibleUtilityActions,
  type ClinicalActionConfig,
  type UtilityActionConfig,
} from '@/features/census/components/patient-row/patientActionMenuConfig';
import type { CensusAccessProfile } from '@/shared/access/censusAccessProfile';
import { canUseCensusUtilityActions } from '@/shared/access/operationalAccessPolicy';
import type {
  PatientActionMenuBinding,
  PatientActionMenuIndicators,
  RowMenuAlign,
} from '@/features/census/components/patient-row/patientRowContracts';
import type { PatientRowAction } from '@/features/census/types/patientRowActionTypes';
import { EMPTY_PATIENT_ROW_INDICATORS } from '@/features/census/controllers/patientRowIndicatorsController';

export interface ResolvePatientActionMenuViewParams {
  isBlocked: boolean;
  readOnly: boolean;
  clinicalEditingDisabled?: boolean;
  accessProfile?: 'default' | 'specialist';
  hasPatientIdentity?: boolean;
  hasHistoryAction: boolean;
  hasClinicalDocumentsAction: boolean;
  hasExamRequestAction: boolean;
  hasImagingRequestAction: boolean;
}

export interface PatientActionMenuViewState {
  showDemographicsAction: boolean;
  showMenuTrigger: boolean;
  showHistoryAction: boolean;
  showUtilityActions: boolean;
  showClinicalSection: boolean;
  showBuiltInClinicalActions: boolean;
  showClinicalDocumentsAction: boolean;
  showExamRequestAction: boolean;
  showImagingRequestAction: boolean;
}

export const resolvePatientActionMenuViewState = ({
  isBlocked,
  readOnly,
  clinicalEditingDisabled = false,
  accessProfile = 'default',
  hasPatientIdentity = true,
  hasHistoryAction,
  hasClinicalDocumentsAction,
  hasExamRequestAction,
  hasImagingRequestAction,
}: ResolvePatientActionMenuViewParams): PatientActionMenuViewState => {
  if (accessProfile === 'specialist') {
    const showClinicalSection = !isBlocked;
    const showClinicalDocumentsAction = showClinicalSection && hasClinicalDocumentsAction;
    const showExamRequestAction = showClinicalSection && hasExamRequestAction;
    const showImagingRequestAction = showClinicalSection && hasImagingRequestAction;

    return {
      showDemographicsAction: !isBlocked,
      showMenuTrigger: false,
      showHistoryAction: false,
      showUtilityActions: false,
      showClinicalSection,
      showBuiltInClinicalActions: false,
      showClinicalDocumentsAction,
      showExamRequestAction,
      showImagingRequestAction,
    };
  }

  const canEditClinical = !readOnly && !clinicalEditingDisabled;
  const showUtilityActions = canEditClinical;
  const showMenuTrigger =
    !readOnly &&
    hasPatientIdentity &&
    (canEditClinical || hasHistoryAction || hasClinicalDocumentsAction);
  const showDemographicsAction = !isBlocked && canEditClinical;
  const showClinicalSection = !isBlocked && (canEditClinical || hasClinicalDocumentsAction);
  const showHistoryAction = !readOnly && hasHistoryAction;

  return {
    showDemographicsAction,
    showMenuTrigger,
    showHistoryAction,
    showUtilityActions,
    showClinicalSection,
    showBuiltInClinicalActions: showClinicalSection && canEditClinical,
    showClinicalDocumentsAction: showClinicalSection && hasClinicalDocumentsAction,
    showExamRequestAction: canEditClinical && showClinicalSection && hasExamRequestAction,
    showImagingRequestAction: canEditClinical && showClinicalSection && hasImagingRequestAction,
  };
};

interface ResolvePatientActionMenuBindingParams extends ResolvePatientActionMenuViewParams {
  align?: RowMenuAlign;
  showCmaAction?: boolean;
  indicators?: Required<PatientActionMenuIndicators>;
}

export const resolvePatientActionMenuBinding = ({
  align = 'top',
  isBlocked,
  readOnly,
  clinicalEditingDisabled,
  accessProfile,
  showCmaAction = true,
  hasPatientIdentity,
  hasHistoryAction,
  hasClinicalDocumentsAction,
  hasExamRequestAction,
  hasImagingRequestAction,
  indicators,
}: ResolvePatientActionMenuBindingParams): PatientActionMenuBinding => ({
  align,
  isBlocked,
  readOnly,
  showCmaAction,
  accessProfile,
  indicators: indicators || EMPTY_PATIENT_ROW_INDICATORS,
  availability: resolvePatientActionMenuViewState({
    isBlocked,
    readOnly,
    clinicalEditingDisabled,
    accessProfile,
    hasPatientIdentity,
    hasHistoryAction,
    hasClinicalDocumentsAction,
    hasExamRequestAction,
    hasImagingRequestAction,
  }),
});

export interface PatientActionMenuCallbackAvailability {
  hasHistoryAction: boolean;
  hasClinicalDocumentsAction: boolean;
  hasExamRequestAction: boolean;
  hasImagingRequestAction: boolean;
}

interface ResolvePatientActionMenuCallbackAvailabilityParams {
  onViewHistory?: () => void;
  onViewClinicalDocuments?: () => void;
  onViewExamRequest?: () => void;
  onViewImagingRequest?: () => void;
}

interface ResolvePatientActionMenuDemographicsInteractionParams {
  accessProfile?: CensusAccessProfile;
  onViewDemographics: () => void;
}

export const resolvePatientActionMenuDemographicsInteraction = ({
  accessProfile = 'default',
  onViewDemographics,
}: ResolvePatientActionMenuDemographicsInteractionParams): (() => void) | undefined =>
  accessProfile === 'specialist' ? undefined : onViewDemographics;

export const resolvePatientActionMenuCallbackAvailability = ({
  onViewHistory,
  onViewClinicalDocuments,
  onViewExamRequest,
  onViewImagingRequest,
}: ResolvePatientActionMenuCallbackAvailabilityParams): PatientActionMenuCallbackAvailability => ({
  hasHistoryAction: typeof onViewHistory === 'function',
  hasClinicalDocumentsAction: typeof onViewClinicalDocuments === 'function',
  hasExamRequestAction: typeof onViewExamRequest === 'function',
  hasImagingRequestAction: typeof onViewImagingRequest === 'function',
});

interface BuildPatientActionMenuModelParams {
  align?: RowMenuAlign;
  isBlocked: boolean;
  readOnly: boolean;
  clinicalEditingDisabled?: boolean;
  accessProfile?: CensusAccessProfile;
  hasPatientIdentity?: boolean;
  showCmaAction?: boolean;
  indicators?: Required<PatientActionMenuIndicators>;
  callbackAvailability: PatientActionMenuCallbackAvailability;
  allowedActions?: readonly PatientRowAction[];
}

export interface PatientActionMenuModel {
  binding: PatientActionMenuBinding;
  utilityActions: UtilityActionConfig[];
}

export const buildPatientActionMenuModel = ({
  align,
  isBlocked,
  readOnly,
  clinicalEditingDisabled = false,
  accessProfile = 'default',
  hasPatientIdentity = true,
  showCmaAction,
  indicators,
  callbackAvailability,
  allowedActions,
}: BuildPatientActionMenuModelParams): PatientActionMenuModel => ({
  binding: resolvePatientActionMenuBinding({
    align,
    showCmaAction,
    isBlocked,
    readOnly,
    clinicalEditingDisabled,
    accessProfile,
    hasPatientIdentity,
    indicators,
    ...callbackAvailability,
  }),
  utilityActions: canUseCensusUtilityActions({
    readOnly: readOnly || clinicalEditingDisabled,
    accessProfile,
  })
    ? getVisibleUtilityActions(isBlocked).filter(
        action => !allowedActions || allowedActions.includes(action.action)
      )
    : [],
});

export interface PatientActionMenuInteractionHandlers {
  handleAction: (action: PatientRowAction) => void;
  handleViewHistory: () => void;
  handleViewClinicalDocuments: () => void;
  handleViewExamRequest: () => void;
  handleViewImagingRequest: () => void;
}

interface BuildPatientActionMenuInteractionHandlersParams {
  onAction: (action: PatientRowAction) => void;
  onViewHistory?: () => void;
  onViewClinicalDocuments?: () => void;
  onViewExamRequest?: () => void;
  onViewImagingRequest?: () => void;
  close: () => void;
}

const invokeAndClose = (callback: (() => void) | undefined, close: () => void) => () => {
  callback?.();
  close();
};

export const buildPatientActionMenuInteractionHandlers = ({
  onAction,
  onViewHistory,
  onViewClinicalDocuments,
  onViewExamRequest,
  onViewImagingRequest,
  close,
}: BuildPatientActionMenuInteractionHandlersParams): PatientActionMenuInteractionHandlers => ({
  handleAction: action => {
    onAction(action);
    close();
  },
  handleViewHistory: invokeAndClose(onViewHistory, close),
  handleViewClinicalDocuments: invokeAndClose(onViewClinicalDocuments, close),
  handleViewExamRequest: invokeAndClose(onViewExamRequest, close),
  handleViewImagingRequest: invokeAndClose(onViewImagingRequest, close),
});

interface ResolvePatientActionMenuPanelModelParams {
  viewState: PatientActionMenuViewState;
  utilityActions: UtilityActionConfig[];
  showCmaAction?: boolean;
  allowedActions?: readonly PatientRowAction[];
}

export interface PatientActionMenuPanelModel {
  shouldRender: boolean;
  showHistoryAction: boolean;
  showUtilityActions: boolean;
  utilityActions: UtilityActionConfig[];
  clinicalActions: readonly ClinicalActionConfig[];
}

export const resolvePatientActionMenuPanelModel = ({
  viewState,
  utilityActions,
  showCmaAction = true,
  allowedActions,
}: ResolvePatientActionMenuPanelModelParams): PatientActionMenuPanelModel => {
  const clinicalActions = viewState.showBuiltInClinicalActions
    ? CLINICAL_ACTIONS.filter(
        action =>
          (action.action !== 'cma' || showCmaAction) &&
          (!allowedActions || allowedActions.includes(action.action))
      )
    : [];

  return {
    shouldRender:
      viewState.showHistoryAction || viewState.showUtilityActions || clinicalActions.length > 0,
    showHistoryAction: viewState.showHistoryAction,
    showUtilityActions: viewState.showUtilityActions,
    utilityActions,
    clinicalActions,
  };
};
