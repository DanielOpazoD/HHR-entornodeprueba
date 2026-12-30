import React, { Suspense, useEffect, useSyncExternalStore } from 'react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { useDailyRecordRecord } from '@/context/DailyRecordContext';
import { resolveShiftNurseSignature } from '@/services/staff/dailyRecordStaffing';
import {
  closeFugaNotificationSession,
  getFugaNotificationSessions,
  registerFugaNotificationHost,
  subscribeFugaNotificationHost,
  syncFugaNotificationSessionsFromRecord,
} from './fugaNotificationHostStore';

const LazyFugaNotificationModal = lazyWithRetry(() =>
  import('./FugaNotificationModal').then(module => ({
    default: module.FugaNotificationModal,
  }))
);

const EMPTY_SESSIONS: ReturnType<typeof getFugaNotificationSessions> = [];

/**
 * Shell-level host for FugaNotificationModal so multiple minimized drafts survive
 * switching census days or modules, retain live same-day corrections and owning-day
 * nurse signatures, and block sending if the discharge is deleted or no longer Fuga.
 */
export const FugaNotificationModalHost: React.FC = () => {
  useEffect(() => registerFugaNotificationHost(), []);

  const sessions = useSyncExternalStore(
    subscribeFugaNotificationHost,
    getFugaNotificationSessions,
    () => EMPTY_SESSIONS
  );
  const currentRecord = useDailyRecordRecord();
  const sessionCount = sessions.length;

  useEffect(() => {
    if (sessionCount === 0 || !currentRecord) return;
    syncFugaNotificationSessionsFromRecord(currentRecord);
  }, [currentRecord, sessionCount]);

  if (sessions.length === 0) return null;

  return (
    <>
      {sessions.map(session => {
        const effectiveSignature =
          session.nursesSignature ||
          (currentRecord && currentRecord.date === session.recordDate
            ? resolveShiftNurseSignature(currentRecord, 'night')
            : '');
        return (
          <Suspense key={session.key} fallback={null}>
            <LazyFugaNotificationModal
              isOpen
              onClose={() => closeFugaNotificationSession(session.key)}
              dischargeItem={session.dischargeItem}
              recordDate={session.recordDate}
              nursesSignatureOverride={effectiveSignature}
              invalidationReason={session.invalidationReason}
              restoreSignal={session.openSignal}
              minimizeSignal={session.minimizeSignal}
            />
          </Suspense>
        );
      })}
    </>
  );
};
