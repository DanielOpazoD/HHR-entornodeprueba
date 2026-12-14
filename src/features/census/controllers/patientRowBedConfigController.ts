import type { ControllerConfirmDescriptor } from '@/shared/contracts/controllers/confirmDescriptor';
import {
  ControllerResult,
  fail,
  failWithCode,
  ok,
} from '@/features/census/controllers/controllerResult';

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
