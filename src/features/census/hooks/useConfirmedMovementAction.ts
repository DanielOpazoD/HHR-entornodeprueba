import { useCallback } from 'react';
import type { ConfirmOptions } from '@/context/UIContext';
import { runConfirmedMovementAction } from '@/features/census/controllers/censusMovementActionConfirmController';
import { useSingleFlightAsyncCommand } from '@/features/census/hooks/useSingleFlightAsyncCommand';

interface UseConfirmedMovementActionParams {
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  notifyError: (title: string, message?: string) => void;
}

interface ConfirmedActionInput {
  dialog: ConfirmOptions;
  run: () => void | Promise<void>;
  errorTitle: string;
}

export const useConfirmedMovementAction = ({
  confirm,
  notifyError,
}: UseConfirmedMovementActionParams) => {
  const { runSingleFlightAsync } = useSingleFlightAsyncCommand();

  return useCallback(
    async ({ dialog, run, errorTitle }: ConfirmedActionInput): Promise<void> => {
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
          run,
        })
      );

      if (result && !result.ok) {
        notifyError(errorTitle, result.error.message);
      }
    },
    [confirm, notifyError, runSingleFlightAsync]
  );
};
