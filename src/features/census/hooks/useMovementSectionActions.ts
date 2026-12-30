import { useCallback } from 'react';
import { useConfirmDialog, useNotification } from '@/context/UIContext';
import { useConfirmedMovementAction } from '@/features/census/hooks/useConfirmedMovementAction';
import type { ControllerConfirmDescriptor } from '@/shared/contracts/controllers/confirmDescriptor';

interface UseMovementSectionActionsParams {
  undoDialog?: ControllerConfirmDescriptor;
  undoErrorTitle: string;
  undoSuccessTitle?: string;
  undoSuccessMessage?: string;
  onUndo: (id: string) => void | boolean | Promise<void | boolean>;
  deleteDialog: ControllerConfirmDescriptor;
  deleteErrorTitle: string;
  onDelete: (id: string) => void | boolean | Promise<void | boolean>;
}

interface UseMovementSectionActionsResult {
  handleUndo: (id: string) => Promise<void>;
  handleDelete: (id: string) => Promise<void>;
}

export const useMovementSectionActions = ({
  undoDialog,
  undoErrorTitle,
  undoSuccessTitle,
  undoSuccessMessage,
  onUndo,
  deleteDialog,
  deleteErrorTitle,
  onDelete,
}: UseMovementSectionActionsParams): UseMovementSectionActionsResult => {
  const { confirm } = useConfirmDialog();
  const { error: notifyError, info: notifyInfo } = useNotification();
  const runConfirmedAction = useConfirmedMovementAction({ confirm, notifyError });

  const handleUndo = useCallback(
    async (id: string) => {
      await runConfirmedAction({
        dialog: undoDialog,
        errorTitle: undoErrorTitle,
        run: () => onUndo(id),
        onExecuted: undoSuccessTitle
          ? () => notifyInfo?.(undoSuccessTitle, undoSuccessMessage)
          : undefined,
      });
    },
    [
      notifyInfo,
      onUndo,
      runConfirmedAction,
      undoDialog,
      undoErrorTitle,
      undoSuccessMessage,
      undoSuccessTitle,
    ]
  );
  const handleDelete = useCallback(
    async (id: string) => {
      await runConfirmedAction({
        dialog: deleteDialog,
        errorTitle: deleteErrorTitle,
        run: () => onDelete(id),
      });
    },
    [deleteDialog, deleteErrorTitle, onDelete, runConfirmedAction]
  );
  return { handleUndo, handleDelete };
};
