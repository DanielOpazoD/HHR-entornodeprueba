import { useCallback, useRef, useState } from 'react';
import type { Notification } from '@/context/uiContracts';
import {
  selectNotificationSlot,
  resolveNotificationDuration,
} from '@/context/ui/uiContextController';

export const useNotificationController = () => {
  // Synchronous snapshot for bursts within one render. Keep timers outside state updaters.
  const visible = useRef<readonly Notification[]>([]);
  const [notifications, setNotifications] = useState<readonly Notification[]>([]);
  const notificationTimersRef = useRef<Map<string, number>>(new Map());

  const clearNotificationTimer = useCallback((id: string) => {
    const timeoutId = notificationTimersRef.current.get(id);
    if (timeoutId !== undefined) {
      window.clearTimeout(timeoutId);
      notificationTimersRef.current.delete(id);
    }
  }, []);

  const clearAllNotificationTimers = useCallback(() => {
    notificationTimersRef.current.forEach(timeoutId => window.clearTimeout(timeoutId));
    notificationTimersRef.current.clear();
  }, []);

  const dismiss = useCallback(
    (id: string) => {
      clearNotificationTimer(id);
      visible.current = visible.current.filter(notification => notification.id !== id);
      setNotifications(visible.current);
    },
    [clearNotificationTimer]
  );

  const dismissAll = useCallback(() => {
    clearAllNotificationTimers();
    visible.current = [];
    setNotifications(visible.current);
  }, [clearAllNotificationTimers]);

  const notify = useCallback(
    (notification: Omit<Notification, 'id'>) => {
      const slot = selectNotificationSlot(visible.current, notification);
      if (!slot) return;
      if (slot.removedId) clearNotificationTimer(slot.removedId);
      clearNotificationTimer(slot.id);
      visible.current = slot.visible;
      setNotifications(slot.visible);

      const duration = resolveNotificationDuration(notification);
      if (duration > 0) {
        const timeoutId = window.setTimeout(() => dismiss(slot.id), duration);
        notificationTimersRef.current.set(slot.id, timeoutId);
      }
    },
    [dismiss, clearNotificationTimer]
  );

  const success = useCallback(
    (title: string, message?: string) => notify({ type: 'success', title, message }),
    [notify]
  );

  const error = useCallback(
    (title: string, message?: string) => notify({ type: 'error', title, message, duration: 8000 }),
    [notify]
  );

  const warning = useCallback(
    (title: string, message?: string) => notify({ type: 'warning', title, message }),
    [notify]
  );

  const info = useCallback(
    (title: string, message?: string) => notify({ type: 'info', title, message }),
    [notify]
  );

  return {
    notifications,
    notify,
    success,
    error,
    warning,
    info,
    dismiss,
    dismissAll,
    clearAllNotificationTimers,
  };
};
