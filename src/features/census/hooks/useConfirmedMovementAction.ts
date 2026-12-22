import { useCallback } from 'react';
import type { ConfirmOptions } from '@/context/UIContext';
import { runConfirmedMovementAction } from '@/features/census/controllers/censusMovementActionConfirmController';
import { useSingleFlightAsyncCommand } from '@/features/census/hooks/useSingleFlightAsyncCommand';

interface UseConfirmedMovementActionParams {
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  notifyError: (title: string, message?: string) => void;
}

interface ConfirmedActionInput {
  dialog?: ConfirmOptions;
  run: () => void | boolean | Promise<void | boolean>;
  errorTitle: string;
  onExecuted?: () => void;
}

export const useConfirmedMovementAction = ({
  confirm,
  notifyError,
}: UseConfirmedMovementActionParams) => {
  const { runSingleFlightAsync } = useSingleFlightAsyncCommand();

  return useCallback(
    async ({ dialog, run, errorTitle, onExecuted }: ConfirmedActionInput): Promise<void> => {
      if (!dialog) {
        const result = await runSingleFlightAsync(async () => {
          try {
            const outcome = await run();
            return { ok: true as const, executed: outcome !== false };
          } catch (error) {
            return {
              ok: false as const,
              error:
                error instanceof Error
                  ? error
                  : new Error('No se pudo completar la acción solicitada.'),
            };
          }
        });
        if (!result) return;
        if (!result.ok) {
          notifyError(errorTitle, result.error.message);
          return;
        }
        if (result.executed) {
          onExecuted?.();
        }
        return;
      }

      let executedOutcome = true;
      const result = await runSingleFlightAsync(() =>
        runConfirmedMovementAction({
          runtime: { confirm },
          dialog: {
            title: dialog.title || 'Confirmar acción',
            message: dialog.message,
            confirmText: dialog.confirmText || 'Confirmar',
            cancelText: dialog.cancelText || 'Cancelar',
            variant: dialog.variant || 'warning',
          },
          run: async () => {
            const outcome = await run();
            executedOutcome = outcome !== false;
          },
        })
      );

      if (!result) return;
      if (!result.ok) {
        notifyError(errorTitle, result.error.message);
        return;
      }
      if (result.executed && executedOutcome) {
        onExecuted?.();
      }
    },
    [confirm, notifyError, runSingleFlightAsync]
  );
};
