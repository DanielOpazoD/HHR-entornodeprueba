/**
 * UI Context
 * Unified context for global UI interactions: notifications and dialogs.
 * Consolidates legacy notification/confirm flows for simpler usage.
 */

import React, { createContext, useContext, useMemo, useEffect, ReactNode } from 'react';
import type { ConfirmOptions, Notification } from '@/context/uiContracts';
import { ToastRenderer } from '@/context/ui/ToastRenderer';
import { useDialogController } from '@/context/ui/useDialogController';
import { useNotificationController } from '@/context/ui/useNotificationController';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';
import {
  SYNC_STALE_OCCUPANT_DISCARDED_EVENT,
  type SyncStaleOccupantDiscardedDetail,
} from '@/shared/storage/syncStaleOccupantEvent';
import {
  SESSION_INACTIVITY_WARNING_EVENT,
  type SessionInactivityWarningDetail,
} from '@/shared/runtime/sessionInactivityEvent';

const LazyConfirmDialogRenderer = React.lazy(() =>
  import('@/context/ui/ConfirmDialogRenderer').then(module => ({
    default: module.ConfirmDialogRenderer,
  }))
);

// ============================================================================
// Types
// ============================================================================

export type {
  ConfirmOptions,
  DialogState,
  Notification,
  NotificationType,
} from '@/context/uiContracts';

// Shared actions stay stable; notifications are private to the provider's renderer.
export interface UIContextType {
  // Notifications
  notify: (notification: Omit<Notification, 'id'>) => void;
  success: (title: string, message?: string) => void;
  error: (title: string, message?: string) => void;
  warning: (title: string, message?: string) => void;
  info: (title: string, message?: string) => void;
  dismiss: (id: string) => void;
  dismissAll: () => void;

  // Dialogs
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  alert: (message: string, title?: string) => Promise<void>;
}

// ============================================================================
// Context
// ============================================================================

export const UIContext = createContext<UIContextType | undefined>(undefined);

export const useOptionalUI = (): UIContextType | undefined => useContext(UIContext);

export const useUI = (): UIContextType => {
  const context = useContext(UIContext);
  if (!context) {
    throw new Error('useUI must be used within a UIProvider');
  }
  return context;
};

// Backward compatibility aliases
export const useNotification = useUI;
export const useConfirmDialog = useUI;

// Toast and dialog renderers are kept inside context module boundaries.

// ============================================================================
// Provider Component
// ============================================================================

export const UIProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const {
    notifications,
    notify,
    success,
    error,
    warning,
    info,
    dismiss,
    dismissAll,
    clearAllNotificationTimers,
  } = useNotificationController();
  const { dialog, confirm, alert, handleDialogConfirm, handleDialogCancel } = useDialogController();

  useEffect(() => {
    return () => {
      clearAllNotificationTimers();
    };
  }, [clearAllNotificationTimers]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return () => undefined;
    }

    const handleStaleOccupantDiscarded = (event: Event) => {
      const detail = (event as CustomEvent<SyncStaleOccupantDiscardedDetail>).detail;
      if (!detail || detail.strippedCount <= 0) {
        return;
      }

      const bedSummary = detail.bedIds.length
        ? `en ${detail.bedIds.length === 1 ? `cama ${detail.bedIds[0]}` : `camas ${detail.bedIds.join(', ')}`}`
        : '';
      const countText =
        detail.strippedCount === 1
          ? '1 cambio pendiente no se aplicó'
          : `${detail.strippedCount} cambios pendientes no se aplicaron`;

      notify({
        type: 'warning',
        title: 'Edición pendiente no aplicada',
        message:
          `${countText} ${bedSummary} porque cambió el paciente de la cama. El registro del paciente actual se mantuvo intacto.`.replace(
            /\s+/g,
            ' '
          ),
        duration: 0,
      });
    };

    const handleInactivityWarning = (event: Event) => {
      const detail = (event as CustomEvent<SessionInactivityWarningDetail>).detail;
      const minutes = Math.max(1, Math.round((detail?.remainingMs ?? 120_000) / 60_000));
      notify({
        type: 'warning',
        title: 'Cierre de sesión por inactividad',
        message: `Tu sesión se cerrará en ${minutes} ${minutes === 1 ? 'minuto' : 'minutos'} por inactividad. Mueve el cursor o presiona una tecla para mantenerla activa.`,
        duration: 15_000,
      });
    };

    window.addEventListener(SYNC_STALE_OCCUPANT_DISCARDED_EVENT, handleStaleOccupantDiscarded);
    window.addEventListener(SESSION_INACTIVITY_WARNING_EVENT, handleInactivityWarning);
    return () => {
      window.removeEventListener(SYNC_STALE_OCCUPANT_DISCARDED_EVENT, handleStaleOccupantDiscarded);
      window.removeEventListener(SESSION_INACTIVITY_WARNING_EVENT, handleInactivityWarning);
    };
  }, [notify]);

  // ========================================================================
  // Render
  // ========================================================================

  const contextValue = useMemo<UIContextType>(
    () => ({
      // Notifications
      notify,
      success,
      error,
      warning,
      info,
      dismiss,
      dismissAll,
      // Dialogs
      confirm,
      alert,
    }),
    [notify, success, error, warning, info, dismiss, dismissAll, confirm, alert]
  );

  return (
    <UIContext.Provider value={contextValue}>
      {children}

      {/* Toast Container */}
      <div
        data-testid="toast-container"
        style={{ zIndex: LAYER_Z_INDEX.toast }}
        className="pointer-events-none fixed inset-x-3 bottom-3 flex max-h-[calc(100dvh-24px)] flex-col gap-2 overflow-y-auto overscroll-contain p-1 no-print sm:inset-x-auto sm:bottom-4 sm:right-4 sm:w-80 sm:max-w-[calc(100vw-32px)]"
      >
        {notifications.map(notification => (
          <ToastRenderer
            key={notification.id}
            notification={notification}
            onDismiss={() => dismiss(notification.id)}
          />
        ))}
      </div>

      {/* Dialog */}
      {dialog.isOpen && (
        <React.Suspense fallback={null}>
          <LazyConfirmDialogRenderer
            dialog={dialog}
            onConfirm={handleDialogConfirm}
            onCancel={handleDialogCancel}
          />
        </React.Suspense>
      )}
    </UIContext.Provider>
  );
};
