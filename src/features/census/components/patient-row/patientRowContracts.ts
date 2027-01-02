import type { CSSProperties } from 'react';
import type { BedDefinition, BedType } from '@/types/domain/beds';
import type { DeviceDetails, DeviceInstance } from '@/types/domain/devices';
import type { PatientData } from '@/types/domain/patient';
import type { UserRole } from '@/types/authRoleTypes';
import type { CensusAccessProfile } from '@/shared/access/censusAccessProfile';
import type { PatientRowAction } from '@/features/census/types/patientRowActionTypes';
import type {
  ClinicalCribInputChangeHandlers,
  MainPatientInputChangeHandlers,
  PatientInputChangeHandlers,
} from '@/features/census/components/patient-row/inputCellTypes';
import type {
  PatientMainRowViewState,
  PatientRowDerivedState,
} from '@/features/census/controllers/patientRowMainViewController';

/**
 * Owner contract for the patient-row subfeature.
 *
 * Derived row shapes use the patient domain type from its canonical home.
 */
export type MaybePromiseVoid = void | Promise<void>;
export type RowMenuAlign = 'top' | 'bottom';

export type PatientRowPatientPatch = Partial<PatientData>;
export type PatientRowPatientField = keyof PatientData;
export type PatientRowPatientDocumentType = PatientData['documentType'];
export type PatientRowDeliveryPatch = Pick<
  PatientData,
  'deliveryRoute' | 'deliveryDate' | 'deliveryCesareanLabor'
>;
export type PatientRowStateContract = Pick<
  PatientData,
  'bedMode' | 'hasCompanionCrib' | 'clinicalCrib' | 'isBlocked' | 'patientName'
>;

export interface PatientBedConfigCallbacks {
  onToggleMode: () => MaybePromiseVoid;
  onToggleCompanion: () => MaybePromiseVoid;
  onToggleClinicalCrib: () => void;
  onUpdateClinicalCrib: (action: 'remove') => void;
}

export interface PatientActionMenuIndicators {
  hasClinicalDocument?: boolean;
  isNewAdmission?: boolean;
}

export interface PatientActionMenuCallbacks {
  onAction: (action: PatientRowAction) => void;
  onViewDemographics: () => void;
  onViewClinicalDocuments?: () => void;
  onViewExamRequest?: () => void;
  onViewImagingRequest?: () => void;
  onViewHistory?: () => void;
}

export interface PatientActionMenuActionFilter {
  allowedActions?: readonly PatientRowAction[];
}

export interface PatientActionMenuAvailability {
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

export interface PatientActionMenuBinding {
  align: RowMenuAlign;
  isBlocked: boolean;
  readOnly: boolean;
  showCmaAction: boolean;
  accessProfile?: CensusAccessProfile;
  indicators: Required<PatientActionMenuIndicators>;
  availability: PatientActionMenuAvailability;
}

export interface PatientDeviceCallbacks {
  onDevicesChange: (devices: string[]) => void;
  onDeviceDetailsChange: (details: DeviceDetails) => void;
  onDeviceHistoryChange: (history: DeviceInstance[]) => void;
  onDeviceBundleChange?: (fields: PatientRowPatientPatch) => void;
}

/** What the «Accesos» cell needs: the patient, and the requests and documents the row allows. */
export interface PatientClinicalAccessProps {
  patient: PatientData;
  censusDate?: string;
  /** A crib reads only its ficha: laboratory, imaging and documents belong to the bed's patient. */
  isSubRow?: boolean;
  onRequestExams?: () => void;
  onRequestImaging?: () => void;
  onViewClinicalDocuments?: () => void;
  clinicalDocumentCount?: number;
}

export interface PatientInputCellsProps {
  data: PatientData;
  parentBedId?: string;
  currentDateString: string;
  isNewAdmission?: boolean;
  isSubRow?: boolean;
  isEmpty?: boolean;
  onChange: PatientInputChangeHandlers;
  onDemo: () => void;
  readOnly?: boolean;
  clinicalEditingDisabled?: boolean;
  accessProfile?: CensusAccessProfile;
  /** Absent on a bed without a patient: the «Accesos» cell stays empty. */
  clinicalAccess?: PatientClinicalAccessProps;
}

export interface PatientBedConfigProps extends PatientBedConfigCallbacks {
  bed: BedDefinition;
  data: PatientData;
  currentDateString: string;
  onDismissCmaBedReminder?: () => MaybePromiseVoid;
  onDismissNeonatalBedReminder?: () => MaybePromiseVoid;
  onHospitalizeNewborn?: () => void;
  isBlocked: boolean;
  hasCompanion: boolean;
  hasClinicalCrib: boolean;
  isCunaMode: boolean;
  readOnly?: boolean;
  align?: RowMenuAlign;
}

export interface PatientMainRowBlockedCellProps {
  bedName?: string;
  blockedReason?: string;
  accessProfile?: CensusAccessProfile;
  canEdit?: boolean;
  onUpdateBlockedReason?: (reason: string) => void;
  onUnblockBed?: () => void;
}

export interface PatientMainRowActionCellProps
  extends
    PatientActionMenuCallbacks,
    PatientActionMenuActionFilter,
    Required<PatientActionMenuIndicators> {
  isBlocked: boolean;
  readOnly: boolean;
  clinicalEditingDisabled?: boolean;
  align: RowMenuAlign;
  showCmaAction?: boolean;
  accessProfile?: CensusAccessProfile;
  hasPatientIdentity?: boolean;
  clinicalDocumentCount?: number;
  isPendingClear?: boolean;
  /** Only an Eloísa episode can be marked «paciente no válido». */
  canMarkInvalid?: boolean;
  /** The bed's patient, for its «Accesos» clinical topics; absent on a blocked bed. */
  clinicalPatient?: PatientData;
  censusDate?: string;
}

export interface PatientMainRowViewProps
  extends
    Omit<
      PatientActionMenuCallbacks,
      'onViewDemographics' | 'onViewExamRequest' | 'onViewImagingRequest' | 'onViewHistory'
    >,
    PatientBedConfigCallbacks {
  bed: BedDefinition;
  bedType: BedType;
  data: PatientData;
  currentDateString: string;
  style?: CSSProperties;
  readOnly: boolean;
  clinicalEditingDisabled?: boolean;
  actionMenuAlign: RowMenuAlign;
  isBlocked: boolean;
  isEmpty: boolean;
  hasCompanion: boolean;
  hasClinicalCrib: boolean;
  isCunaMode: boolean;
  indicators: Required<PatientActionMenuIndicators>;
  mainRowViewState: PatientMainRowViewState;
  accessProfile?: CensusAccessProfile;
  onOpenDemographics: () => void;
  onOpenClinicalDocuments: () => void;
  onOpenExamRequest: () => void;
  onOpenImagingRequest: () => void;
  onOpenHistory: () => void;
  onToggleBedType: () => void;
  onUpdateBlockedReason?: (reason: string) => void;
  onUnblockBed?: () => void;
  onChange: MainPatientInputChangeHandlers;
  clinicalDocumentCount?: number;
  isPendingClear?: boolean;
}

export interface PatientSubRowViewProps {
  data: PatientData;
  parentBedId?: string;
  currentDateString: string;
  readOnly: boolean;
  clinicalEditingDisabled?: boolean;
  accessProfile?: CensusAccessProfile;
  style?: CSSProperties;
  isPendingClear?: boolean;
  onOpenDemographics: () => void;
  onOpenHistory: () => void;
  onRemoveClinicalCrib: () => Promise<void>;
  onChange: ClinicalCribInputChangeHandlers;
}

export interface PatientRowModalsProps {
  bedId: string;
  data: PatientData;
  currentDateString: string;
  isSubRow: boolean;
  showDemographics: boolean;
  showClinicalDocuments: boolean;
  canOpenClinicalDocuments: boolean;
  showExamRequest: boolean;
  canOpenExamRequest: boolean;
  showImagingRequest: boolean;
  canOpenImagingRequest: boolean;
  showHistory: boolean;
  canOpenHistory: boolean;
  onCloseDemographics: () => void;
  onCloseClinicalDocuments: () => void;
  onCloseExamRequest: () => void;
  onCloseImagingRequest: () => void;
  onCloseHistory: () => void;
  onSaveDemographics: (fields: Partial<PatientData>) => void;
  onSaveCribDemographics: (fields: Partial<PatientData>) => void;
  onRevertEmptyDemographics: () => void;
  canUseArbitraryAdmissionDate?: boolean;
}

export interface PatientRowProps {
  bed: BedDefinition;
  data: PatientData;
  currentDateString: string;
  getRecordLastUpdated?: () => string | undefined;
  onAction: (action: PatientRowAction, bedId: string, patient: PatientData) => void;
  readOnly?: boolean;
  clinicalEditingDisabled?: boolean;
  actionMenuAlign?: RowMenuAlign;
  isSubRow?: boolean;
  bedType: BedType;
  role?: UserRole;
  accessProfile?: CensusAccessProfile;
  wasDischargedSameDay?: boolean;
  style?: CSSProperties;
  isPendingClear?: boolean;
  clinicalDocumentCount?: number;
}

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

export interface PatientRowBedConfigActions {
  toggleBedMode: () => Promise<void>;
  toggleCompanionCrib: () => Promise<void>;
  toggleClinicalCrib: () => void;
  removeClinicalCrib: () => Promise<void>;
}

export interface PatientRowBedTypeToggleHandlers {
  readonly onToggleBedType: () => void;
  readonly onUpdateClinicalCrib: (action: 'remove') => void;
  readonly onUpdateBlockedReason?: (reason: string) => void;
  readonly onUnblockBed?: () => void;
}

export interface PatientRowModalSavers {
  readonly onSaveDemographics: (fields: Partial<PatientData>) => void;
  readonly onSaveCribDemographics: (fields: Partial<PatientData>) => void;
  readonly onRevertEmptyDemographics: () => void;
}

export interface PatientRowInputHandlers {
  readonly mainInputChangeHandlers: MainPatientInputChangeHandlers;
  readonly cribInputChangeHandlers: ClinicalCribInputChangeHandlers;
}

export interface PatientRowRuntime {
  readonly bedTypeToggles: PatientRowBedTypeToggleHandlers;
  readonly rowState: PatientRowDerivedState;
  readonly uiState: PatientRowUiState;
  readonly handlers: PatientRowInputHandlers;
  readonly modalSavers: PatientRowModalSavers;
  readonly bedConfigActions: PatientRowBedConfigActions;
  readonly handleAction: (action: PatientRowAction) => void;
}

export interface PatientRowBindings {
  readonly mainRowProps: PatientMainRowViewProps;
  readonly subRowProps: PatientSubRowViewProps;
  readonly modalsProps: PatientRowModalsProps;
}
