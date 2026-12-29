import type { MouseEventHandler } from 'react';

import type {
  PatientBedConfigProps,
  RowMenuAlign,
} from '@/features/census/components/patient-row/patientRowContracts';

interface PatientBedConfigMenuBindings {
  align: RowMenuAlign;
  showClinicalCribToggle: boolean;
  showClinicalCribActions: boolean;
  showLegacyCompanionCleanup: boolean;
  showHospitalizeNewborn: boolean;
  onToggleClinicalCrib: () => void;
  onClearLegacyCompanion: () => void;
  onRemoveClinicalCrib: MouseEventHandler<HTMLButtonElement>;
  onHospitalizeNewborn?: () => void;
}

interface PatientBedConfigDisplayBindings {
  bedName: string;
  showCunaIcon: boolean;
  showDaysCounter: boolean;
  daysHospitalized: number | null;
  showIndicators: boolean;
  indicators: Array<{
    key: string;
    className: string;
    title?: string;
    label: string;
  }>;
}

export interface PatientBedConfigSections {
  display: PatientBedConfigDisplayBindings;
  menu: PatientBedConfigMenuBindings;
}

interface BuildPatientBedConfigSectionsParams {
  props: Omit<PatientBedConfigProps, 'onToggleMode'>;
  viewState: {
    daysHospitalized: number | null;
    indicators: Array<{
      key: string;
      className: string;
      title?: string;
      label: string;
    }>;
    showDaysCounter: boolean;
    showIndicators: boolean;
    showMenu: boolean;
    showClinicalCribToggle: boolean;
    showClinicalCribActions: boolean;
    showLegacyCompanionCleanup: boolean;
  };
  handlers: {
    handleToggleCompanion: () => void;
    handleToggleClinicalCrib: () => void;
    handleRemoveClinicalCrib: MouseEventHandler<HTMLButtonElement>;
  };
}

export const buildPatientBedConfigSections = ({
  props,
  viewState,
  handlers,
}: BuildPatientBedConfigSectionsParams): PatientBedConfigSections => ({
  display: {
    bedName: props.isCunaMode ? `C-${props.bed.name}` : props.bed.name,
    showCunaIcon: false,
    showDaysCounter: viewState.showDaysCounter,
    daysHospitalized: viewState.daysHospitalized,
    showIndicators: viewState.showIndicators,
    indicators: props.isCunaMode
      ? viewState.indicators.filter(indicator => indicator.key !== 'cuna')
      : viewState.indicators,
  },
  menu: {
    align: props.align || 'top',
    showClinicalCribToggle: viewState.showClinicalCribToggle,
    showClinicalCribActions: viewState.showClinicalCribActions,
    showLegacyCompanionCleanup: viewState.showLegacyCompanionCleanup,
    showHospitalizeNewborn: Boolean(
      props.isCunaMode && props.data.patientName?.trim() && props.onHospitalizeNewborn
    ),
    onToggleClinicalCrib: handlers.handleToggleClinicalCrib,
    onClearLegacyCompanion: handlers.handleToggleCompanion,
    onRemoveClinicalCrib: handlers.handleRemoveClinicalCrib,
    onHospitalizeNewborn: props.onHospitalizeNewborn,
  },
});
