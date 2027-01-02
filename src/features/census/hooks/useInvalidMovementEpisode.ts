import { useCallback } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useConfirmDialog, useNotification } from '@/context/UIContext';
import { useStabilityRules } from '@/hooks/useStabilityRules';
import { canEditAppModule } from '@/shared/access/operationalAccessPolicy';
import { isE2EEditableRecordOverrideEnabled } from '@/shared/runtime/e2eRuntime';
import type { AccreditedEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { PREVIOUS_DAY_UNCHECKED_MESSAGE } from '@/features/census/controllers/censusActionNotificationController';
import type { MovementConfirmDialog } from '@/features/census/controllers/censusMovementActionConfirmController';

interface UseInvalidMovementEpisodeParams<TItem extends { id: string }> {
  recordDate: string;
  confirmDialog: MovementConfirmDialog;
  resolveBedId: (item: TItem) => string;
  deleteMovement: (id: string) => void | boolean | Promise<void | boolean>;
}

/**
 * Shared «Paciente no válido» workflow for discharges, transfers, and CMA:
 * 1. Guards role + open census day
 * 2. Confirms once
 * 3. Persists the immutable server invalid-episode mark first
 * 4. Soft-deletes the current movement and verifies persistence succeeded
 * 5. Cleans the episode from the previous editable day when applicable
 */
export const useInvalidMovementEpisode = <TItem extends { id: string }>({
  recordDate,
  confirmDialog,
  resolveBedId,
  deleteMovement,
}: UseInvalidMovementEpisodeParams<TItem>) => {
  const { role } = useAuth();
  const { canPerformActions } = useStabilityRules(recordDate ? { date: recordDate } : null);
  const canMarkInvalid =
    canPerformActions && (canEditAppModule(role, 'CENSUS') || isE2EEditableRecordOverrideEnabled());
  const { confirm } = useConfirmDialog();
  const { error: notifyError, warning } = useNotification();

  const handleMarkMovementInvalid = useCallback(
    async (item: TItem, clinicalEpisodeId: AccreditedEpisodeId) => {
      if (!canMarkInvalid) return;
      try {
        if (!(await confirm(confirmDialog))) return;
      } catch {
        notifyError('No se pudo marcar como no válido', 'No se pudo confirmar la acción.');
        return;
      }
      // Mark first: once the movement is gone, only the mark keeps the sync from filing it again.
      try {
        const { markClinicalEpisodeInvalid } =
          await import('@/services/repositories/invalidClinicalEpisodeService');
        await markClinicalEpisodeInvalid({
          clinicalEpisodeId,
          censusDate: recordDate,
          bedId: resolveBedId(item),
        });
      } catch {
        notifyError(
          'No se pudo marcar como no válido',
          'No se eliminó nada; revisa la conexión y reintenta.'
        );
        return;
      }

      const deleted = await Promise.resolve(deleteMovement(item.id));
      if (deleted === false) {
        notifyError(
          'No se pudo eliminar el registro',
          'El episodio quedó marcado como no válido, pero no se pudo quitar del censo actual. Reintenta.'
        );
        return;
      }

      let previousDay: string | null;
      try {
        const { cleanAndDescribePreviousDay } =
          await import('@/features/census/controllers/invalidEpisodePreviousDayCleanup');
        previousDay = await cleanAndDescribePreviousDay({
          censusDate: recordDate,
          clinicalEpisodeId,
        });
      } catch {
        previousDay = PREVIOUS_DAY_UNCHECKED_MESSAGE;
      }
      if (previousDay) warning('Revisar el día anterior', previousDay);
    },
    [
      canMarkInvalid,
      confirm,
      confirmDialog,
      deleteMovement,
      notifyError,
      recordDate,
      resolveBedId,
      warning,
    ]
  );

  return {
    canMarkInvalid,
    handleMarkMovementInvalid: canMarkInvalid ? handleMarkMovementInvalid : undefined,
  };
};
