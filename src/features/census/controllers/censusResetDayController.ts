import type { ControllerConfirmDescriptor } from '@/shared/contracts/controllers/confirmDescriptor';
import {
  type ControllerResult,
  failWithCode,
  ok,
} from '@/features/census/controllers/controllerResult';
import { canResetOrDeleteDailyRecord } from '@/shared/access/operationalAccessPolicy';

interface ResetDayPermissionResult {
  canDeleteRecord: boolean;
  denialMessage: string;
}

interface ResetDayRuntimeActions {
  warning: (title: string, message: string) => void;
  confirm: (descriptor: ControllerConfirmDescriptor) => Promise<boolean>;
  resetDay: () => void;
}

type ResetDayExecutionOutcome = 'denied' | 'cancelled' | 'reset';
type ResetDayRuntimeResult = ControllerResult<
  { outcome: ResetDayExecutionOutcome },
  'CONFIRMATION_FAILED'
>;

interface ResolveResetDayPermissionParams {
  role: string | undefined;
  isToday: boolean;
}

const DELETE_DENIED_TITLE = 'Acceso Denegado';

const NO_PERMISSION_MESSAGE = 'No tienes permisos para reiniciar este registro.';
const NON_ADMIN_OLD_DATE_MESSAGE =
  'Solo el administrador puede eliminar registros de días anteriores. Los enfermeros solo pueden reiniciar el día actual.';

export const resolveResetDayPermission = ({
  role,
  isToday,
}: ResolveResetDayPermissionParams): ResetDayPermissionResult => {
  const canDeleteRecord = canResetOrDeleteDailyRecord({ role, isToday });
  const denied = isToday ? NO_PERMISSION_MESSAGE : NON_ADMIN_OLD_DATE_MESSAGE;
  return { canDeleteRecord, denialMessage: canDeleteRecord ? '' : denied };
};

export interface ResetDayMenuEntryState {
  visible: boolean;
  enabled: boolean;
  title: string;
}

/** Read-only viewers without the permission do not see the entry; others see why it is off. */
export const resolveResetDayMenuEntryState = ({
  readOnly,
  canDeleteRecord,
  deniedMessage,
}: {
  readOnly: boolean;
  canDeleteRecord: boolean;
  deniedMessage: string;
}): ResetDayMenuEntryState => ({
  visible: !readOnly || canDeleteRecord,
  enabled: canDeleteRecord,
  title: canDeleteRecord ? 'Eliminar todos los datos del día' : deniedMessage,
});

const RESET_DAY_CONFIRM_DIALOG: ControllerConfirmDescriptor = {
  title: 'Reiniciar registro del día',
  message:
    '¿Está seguro de que desea ELIMINAR todos los datos del día?\n\nEsto eliminará el registro completo y podrá crear uno nuevo (copiar del anterior o en blanco).',
  confirmText: 'Sí, reiniciar',
  cancelText: 'Cancelar',
  variant: 'danger',
  requireInputConfirm: 'Eliminardia',
};

export const executeResetDayController = async (
  permission: ResetDayPermissionResult,
  actions: ResetDayRuntimeActions
): Promise<ResetDayRuntimeResult> => {
  if (!permission.canDeleteRecord) {
    actions.warning(DELETE_DENIED_TITLE, permission.denialMessage);
    return ok({ outcome: 'denied' });
  }

  try {
    const confirmed = await actions.confirm(RESET_DAY_CONFIRM_DIALOG);
    if (!confirmed) {
      return ok({ outcome: 'cancelled' });
    }

    actions.resetDay();
    return ok({ outcome: 'reset' });
  } catch {
    return failWithCode('CONFIRMATION_FAILED', 'No se pudo confirmar el reinicio del registro.');
  }
};
