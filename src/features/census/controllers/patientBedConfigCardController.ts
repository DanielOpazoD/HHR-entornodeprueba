import type { MouseEventHandler } from 'react';
import type {
  PatientBedConfigProps,
  RowMenuAlign,
} from '@/features/census/components/patient-row/patientRowContracts';
import type { ControllerConfirmDescriptor } from '@/features/census/types/confirmDescriptor';
import {
  type ControllerResult,
  fail,
  failWithCode,
  ok,
} from '@/features/census/controllers/controllerResult';
import { calculateOperationalHospitalizedDays } from '@/utils/clinicalDayUtils';

interface CalculateBedOperationalDaysParams {
  admissionDate?: string;
  currentDate?: string;
}

/** Elapsed 0-based operational days on a bed (distinct from 1-based inclusive `calculateHospitalizedDays`). */
export const calculateBedOperationalDays = ({
  admissionDate,
  currentDate,
}: CalculateBedOperationalDaysParams): number | null =>
  calculateOperationalHospitalizedDays(admissionDate, currentDate);

export interface PatientBedIndicatorsParams {
  isCunaMode: boolean;
  hasCompanion: boolean;
  hasClinicalCrib: boolean;
}

export interface PatientBedIndicator {
  key: 'cuna';
  label: string;
  title?: string;
  className: string;
}

export const resolvePatientBedIndicators = ({
  isCunaMode,
  hasCompanion: _hasCompanion,
  hasClinicalCrib: _hasClinicalCrib,
}: PatientBedIndicatorsParams): PatientBedIndicator[] => {
  const indicators: PatientBedIndicator[] = [];

  if (isCunaMode) {
    indicators.push({
      key: 'cuna',
      label: 'CUNA',
      className:
        'text-[9px] bg-pink-100 text-pink-700 font-bold px-1 rounded-sm border border-pink-200',
    });
  }

  return indicators;
};

interface BuildPatientBedConfigCardStateParams {
  admissionDate?: string;
  currentDateString: string;
  patientName?: string;
  isBlocked: boolean;
  hasCompanion: boolean;
  hasClinicalCrib: boolean;
  isCunaMode: boolean;
  readOnly: boolean;
}

export const buildPatientBedConfigCardState = ({
  admissionDate,
  currentDateString,
  patientName,
  isBlocked,
  hasCompanion,
  hasClinicalCrib,
  isCunaMode,
  readOnly,
}: BuildPatientBedConfigCardStateParams) => {
  const daysHospitalized = calculateBedOperationalDays({
    admissionDate,
    currentDate: currentDateString,
  });
  const hasPatient = Boolean(patientName);
  const indicators = resolvePatientBedIndicators({
    isCunaMode,
    hasCompanion,
    hasClinicalCrib,
  });

  return {
    daysHospitalized,
    hasPatient,
    indicators,
    showDaysCounter: !isBlocked && hasPatient && daysHospitalized !== null,
    showIndicators: !isBlocked,
    showMenu: !isBlocked && !readOnly,
    showClinicalCribToggle: !isCunaMode,
    showClinicalCribActions: hasClinicalCrib,
    showLegacyCompanionCleanup: hasCompanion,
  };
};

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

interface BedConfigInput {
  bedId: string;
  isCunaMode: boolean;
  hasCompanion: boolean;
  updatePatient: (
    bedId: string,
    field: 'bedMode' | 'hasCompanionCrib',
    value: 'Cama' | 'Cuna' | boolean
  ) => void;
}

export const executeToggleBedModeController = async ({
  bedId,
  isCunaMode,
  hasCompanion,
  updatePatient,
  confirm,
}: BedConfigInput & {
  confirm: (options: ControllerConfirmDescriptor) => Promise<boolean>;
}): Promise<
  ControllerResult<
    { outcome: 'updated' | 'cancelled'; nextMode: 'Cama' | 'Cuna' },
    'CONFIRMATION_FAILED'
  >
> => {
  const nextMode = isCunaMode ? 'Cama' : 'Cuna';
  if (nextMode === 'Cuna' && hasCompanion) {
    try {
      const confirmed = await confirm({
        title: 'Cambiar a modo Cuna',
        message:
          'Se eliminará la configuración neonatal heredada antes de cambiar a Cuna RN. ¿Desea continuar?',
        confirmText: 'Sí, continuar',
        cancelText: 'Cancelar',
        variant: 'warning',
      });
      if (!confirmed) return ok({ outcome: 'cancelled', nextMode });
    } catch {
      return failWithCode('CONFIRMATION_FAILED', 'No se pudo confirmar el cambio de modo de cama.');
    }
    updatePatient(bedId, 'hasCompanionCrib', false);
  }
  updatePatient(bedId, 'bedMode', nextMode);
  return ok({ outcome: 'updated', nextMode });
};

export const executeToggleCompanionCribController = async ({
  bedId,
  isCunaMode,
  hasCompanion,
  updatePatient,
  alert,
}: BedConfigInput & { alert: (message: string, title?: string) => Promise<void> }) => {
  if (isCunaMode && !hasCompanion) {
    const error = {
      code: 'COMPANION_NOT_ALLOWED_IN_CUNA',
      title: 'Acción no permitida',
      message: 'La configuración neonatal heredada no está disponible en modo Cuna RN.',
    } as const;
    try {
      await alert(error.message, error.title);
    } catch {
      return failWithCode(
        'ALERT_FAILED',
        'No se pudo mostrar la alerta de configuración neonatal.'
      );
    }
    return fail(error);
  }
  const nextValue = !hasCompanion;
  updatePatient(bedId, 'hasCompanionCrib', nextValue);
  return ok({ outcome: 'updated' as const, nextValue });
};

export const executeToggleClinicalCribController = ({
  bedId,
  hasClinicalCrib,
  updateClinicalCrib,
}: {
  bedId: string;
  hasClinicalCrib: boolean;
  updateClinicalCrib: (bedId: string, field: 'create' | 'remove') => void;
}) => {
  const action = hasClinicalCrib ? 'remove' : 'create';
  updateClinicalCrib(bedId, action);
  return { action } as const;
};
