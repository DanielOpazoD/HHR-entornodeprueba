import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConfirmOptions, DialogState } from '@/context/uiContracts';
import {
  createAlertDialogState,
  createConfirmDialogState,
  createInitialDialogState,
} from '@/context/ui/uiContextController';
import { onSessionChange } from '@/services/session/sessionStorageTransition';

export const useDialogController = () => {
  const pending = useRef<DialogState | null>(null);
  const [dialog, setDialog] = useState<DialogState>(createInitialDialogState);

  // Register immediately, including two requests batched into a single React render.
  const show = useCallback((next: DialogState) => {
    pending.current?.resolve?.(false);
    pending.current = next;
    setDialog(next);
  }, []);

  const confirm = useCallback(
    (options: ConfirmOptions): Promise<boolean> =>
      new Promise(resolve => {
        const next = createConfirmDialogState(options, resolve);
        const action = next.onCancelAction;
        // A replaced dialog may still be mounted until the next React commit.
        if (action) {
          next.onCancelAction = () => {
            if (pending.current === next) action();
          };
        }
        show(next);
      }),
    [show]
  );

  const alert = useCallback(
    (message: string, title?: string): Promise<void> =>
      new Promise(resolve => show(createAlertDialogState(message, title, resolve))),
    [show]
  );

  const finish = (accepted: boolean) => {
    if (pending.current !== dialog) return;
    pending.current = null;
    dialog.resolve?.(accepted);
    setDialog(createInitialDialogState());
  };

  useEffect(() => {
    const cancel = () => {
      pending.current?.resolve?.(false);
      pending.current = null;
    };
    const unsubscribe = onSessionChange(() => {
      if (!pending.current) return;
      cancel();
      setDialog(createInitialDialogState());
    });
    return () => {
      unsubscribe();
      cancel();
    };
  }, []);

  return {
    dialog,
    confirm,
    alert,
    handleDialogConfirm: () => finish(true),
    handleDialogCancel: () => finish(false),
  };
};
