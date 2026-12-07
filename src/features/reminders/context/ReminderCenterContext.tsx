import React from 'react';
import { useAuth } from '@/context/AuthContext';
import { createReminderUseCases } from '@/features/reminders/application/reminderUseCases';
import {
  ReminderCenterContext,
  type ReminderCenterContextValue,
  useReminderCenter as useReminderCenterContract,
} from '@/context/reminderCenterContextContract';
import {
  filterVisibleReminders,
  getReminderUnreadCount,
  hasUrgentVisibleReminders,
  sortRemindersByPriority,
} from '@/features/reminders/domain/reminderVisibility';
import { getCurrentShift } from '@/utils/clinicalDayUtils';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';
import type { Reminder } from '@/types/reminders';
import { recordOperationalTelemetry } from '@/services/observability/operationalTelemetryRecorder';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';

const buildUserName = (displayName?: string | null, email?: string | null): string =>
  displayName?.trim() || email?.trim() || 'Usuario del sistema';

const reminderUseCases = createReminderUseCases();

export const ReminderCenterProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { currentUser, role, isAuthenticated, remoteSyncStatus } = useAuth();
  const [reminders, setReminders] = React.useState<Reminder[]>([]);
  const [readReminderIds, setReadReminderIds] = React.useState<string[]>([]);
  const [isOpen, setIsOpen] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [isAvailable, setIsAvailable] = React.useState(true);
  const [canResolveReadStates, setCanResolveReadStates] = React.useState(true);
  const [clinicalWindow, setClinicalWindow] = React.useState(() => {
    const now = new Date();
    return {
      currentDate: getClinicalCalendarDateISO(now),
      currentShift: getCurrentShift(now),
    };
  });
  const readReminderIdsRef = React.useRef<string[]>([]);

  React.useEffect(() => {
    readReminderIdsRef.current = readReminderIds;
  }, [readReminderIds]);

  React.useEffect(() => {
    const refreshWindow = () => {
      const now = new Date();
      const nextDate = getClinicalCalendarDateISO(now);
      const nextShift = getCurrentShift(now);
      setClinicalWindow(previous =>
        previous.currentDate === nextDate && previous.currentShift === nextShift
          ? previous
          : { currentDate: nextDate, currentShift: nextShift }
      );
    };
    const onInterval = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      refreshWindow();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') refreshWindow();
    };
    const timeoutId = window.setInterval(onInterval, 60000);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(timeoutId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  // The reminder window and its read receipts follow the hospital day, like the shift (TIME-02).
  const { currentDate, currentShift } = clinicalWindow;
  const visibleReminders = React.useMemo(
    () =>
      sortRemindersByPriority(
        reminders.filter(
          reminder =>
            filterVisibleReminders([reminder], {
              role,
              shift: currentShift,
              currentDate,
            }).length > 0
        )
      ),
    [currentDate, currentShift, reminders, role]
  );
  const unreadReminders = React.useMemo(
    () =>
      filterVisibleReminders(visibleReminders, {
        role,
        shift: currentShift,
        currentDate,
        readReminderIds,
      }),
    [currentDate, currentShift, readReminderIds, role, visibleReminders]
  );

  if (useChangedOnRender([isAuthenticated, remoteSyncStatus])) {
    if (!isAuthenticated || remoteSyncStatus !== 'ready') {
      setReadReminderIds([]);
      setReminders([]);
      setLoading(false);
      setIsAvailable(!isAuthenticated);
      setCanResolveReadStates(false);
      if (isAuthenticated) setIsOpen(false);
    } else {
      setLoading(true);
      setIsAvailable(true);
      setCanResolveReadStates(true);
    }
  }
  React.useEffect(() => {
    if (!isAuthenticated || remoteSyncStatus !== 'ready') return;
    const unsubscribe = reminderUseCases.subscribeToReminderFeed({
      onOutcome: outcome => {
        const nextReminders = outcome.data;
        setReminders(nextReminders);
        setLoading(false);
        if (outcome.status === 'success') {
          setIsAvailable(true);
          setCanResolveReadStates(true);
          recordOperationalTelemetry(
            {
              category: 'reminders',
              operation: 'center_subscription_ready',
              status: 'success',
              context: {
                count: nextReminders.length,
              },
            },
            { allowSuccess: true }
          );
          return;
        }

        if (outcome.status === 'degraded' && outcome.reason === 'cached_snapshot') {
          setReminders(nextReminders);
          setLoading(false);
          setIsAvailable(false);
          setCanResolveReadStates(true);
          return;
        }

        if (outcome.status === 'degraded' || outcome.status === 'failed') {
          setLoading(false);
          setIsAvailable(false);
          setCanResolveReadStates(false);
          recordOperationalTelemetry({
            category: 'reminders',
            operation: 'center_subscription_ready',
            status: 'degraded',
            issues: outcome.issues.map(issue => issue.userSafeMessage || issue.message) || [
              'El centro de avisos quedo temporalmente no disponible.',
            ],
          });
        }
      },
    });

    return unsubscribe;
  }, [isAuthenticated, remoteSyncStatus]);

  const readStateInputsChanged = useChangedOnRender([
    currentDate,
    currentShift,
    currentUser?.uid,
    canResolveReadStates,
    visibleReminders,
  ]);
  if (
    readStateInputsChanged &&
    canResolveReadStates &&
    (!currentUser?.uid || visibleReminders.length === 0)
  ) {
    setReadReminderIds([]);
  }
  React.useEffect(() => {
    if (!canResolveReadStates || !currentUser?.uid || visibleReminders.length === 0) return;

    let cancelled = false;
    void (async () => {
      const result = await reminderUseCases.resolveReminderReadStates({
        reminders: visibleReminders,
        userId: currentUser.uid,
        shift: currentShift,
        dateKey: currentDate,
      });

      if (cancelled) return;
      setReadReminderIds(result.data);
    })();

    return () => {
      cancelled = true;
    };
  }, [canResolveReadStates, currentDate, currentShift, currentUser?.uid, visibleReminders]);

  const markReminderAsRead = React.useCallback(
    async (reminderId: string) => {
      if (!currentUser?.uid) return;
      if (readReminderIdsRef.current.includes(reminderId)) return;

      const result = await reminderUseCases.markReminderAsRead({
        reminderId,
        receipt: reminderUseCases.buildReadReceipt({
          userId: currentUser.uid,
          userName: buildUserName(currentUser.displayName, currentUser.email),
          shift: currentShift,
          dateKey: currentDate,
        }),
      });

      if (result.status === 'failed') {
        return;
      }

      setReadReminderIds(previous =>
        previous.includes(reminderId) ? previous : [...previous, reminderId]
      );
    },
    [currentDate, currentShift, currentUser]
  );

  const value = React.useMemo<ReminderCenterContextValue>(
    () => ({
      reminders: visibleReminders,
      unreadReminders,
      unreadCount: getReminderUnreadCount(visibleReminders, {
        role,
        shift: currentShift,
        currentDate,
        readReminderIds,
      }),
      hasUrgentUnread: hasUrgentVisibleReminders(visibleReminders, {
        role,
        shift: currentShift,
        currentDate,
        readReminderIds,
      }),
      currentShift,
      currentDate,
      isOpen,
      loading,
      isAvailable,
      openCenter: () => setIsOpen(true),
      closeCenter: () => setIsOpen(false),
      markReminderAsRead,
    }),
    [
      currentDate,
      isAvailable,
      currentShift,
      isOpen,
      loading,
      markReminderAsRead,
      readReminderIds,
      role,
      unreadReminders,
      visibleReminders,
    ]
  );

  return <ReminderCenterContext.Provider value={value}>{children}</ReminderCenterContext.Provider>;
};

export const useReminderCenter = useReminderCenterContract;
