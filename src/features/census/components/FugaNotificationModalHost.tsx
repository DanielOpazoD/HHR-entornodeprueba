import React, { Suspense, useEffect, useSyncExternalStore } from 'react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { useDailyRecordRecord } from '@/context/DailyRecordContext';
import { resolveShiftNurseSignature } from '@/services/staff/dailyRecordStaffing';
import {
  closeFugaNotificationSession,
  getFugaNotificationSessions,
  registerFugaNotificationHost,
  resolveDischargeFugaInvalidation,
  setFugaNotificationSessionMinimized,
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
 * switching census days or modules, at most one dialog is expanded at a time,
 * owning-day corrections and nurse signatures are retained, and deleted/retyped
 * discharges are blocked from sending.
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
        const isOwningRecordActive =
          Boolean(currentRecord) && currentRecord?.date === session.recordDate;
        const liveMatch = isOwningRecordActive
          ? currentRecord?.discharges?.find(
              item => item.id === session.dischargeItem.id && !item.deletedAt
            )
          : undefined;
        const effectiveDischarge = liveMatch ?? session.dischargeItem;
        const effectiveInvalidation = isOwningRecordActive
          ? resolveDischargeFugaInvalidation(liveMatch)
          : session.invalidationReason;
        const effectiveSignature =
          session.nursesSignature ||
          (isOwningRecordActive ? resolveShiftNurseSignature(currentRecord, 'night') : '');

        return (
          <Suspense key={session.key} fallback={null}>
            <LazyFugaNotificationModal
              isOpen
              onClose={() => closeFugaNotificationSession(session.key)}
              dischargeItem={effectiveDischarge}
              recordDate={session.recordDate}
              nursesSignatureOverride={effectiveSignature}
              invalidationReason={effectiveInvalidation}
              minimized={session.minimized}
              onMinimizedChange={next => setFugaNotificationSessionMinimized(session.key, next)}
            />
          </Suspense>
        );
      })}
    </>
  );
};
