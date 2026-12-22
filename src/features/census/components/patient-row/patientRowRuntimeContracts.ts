import type { PatientData } from '@/types/domain/patient';

import type { PatientRowAction } from '@/features/census/types/patientRowActionTypes';
import type { PatientRowDerivedState } from '@/features/census/controllers/patientRowMainViewController';
import type {
  ClinicalCribInputChangeHandlers,
  MainPatientInputChangeHandlers,
} from '@/features/census/components/patient-row/inputCellTypes';
import type {
  PatientMainRowViewProps,
  PatientRowModalsProps,
  PatientSubRowViewProps,
} from '@/features/census/components/patient-row/patientRowContracts';
import type { PatientRowBedConfigActions } from '@/features/census/components/patient-row/usePatientRowBedConfigActions';
import type { PatientRowUiState } from '@/features/census/components/patient-row/usePatientRowUiState';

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
