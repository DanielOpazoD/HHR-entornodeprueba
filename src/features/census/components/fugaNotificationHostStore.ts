import type { DischargeData } from '@/types/domain/movements';
import { resolveShiftNurseSignature } from '@/services/staff/dailyRecordStaffing';
import type { DailyRecordStaffingState } from '@/types/domain/dailyRecordSlices';

export type FugaSessionInvalidationReason = 'deleted' | 'no_longer_fuga' | null;

export interface FugaNotificationHostSession {
  key: string;
  dischargeItem: DischargeData;
  recordDate: string;
  nursesSignature: string;
  invalidationReason: FugaSessionInvalidationReason;
  minimized: boolean;
}

interface SyncableFugaRecord extends DailyRecordStaffingState {
  date: string;
  discharges?: DischargeData[];
}

let sessions: FugaNotificationHostSession[] = [];
const hostTokens = new Set<symbol>();
const listeners = new Set<() => void>();

const notifyListeners = () => {
  listeners.forEach(listener => listener());
};

const buildSessionKey = (recordDate: string, dischargeId: string): string =>
  `${recordDate}:${dischargeId}`;

export const resolveDischargeFugaInvalidation = (
  discharge: DischargeData | null | undefined
): FugaSessionInvalidationReason => {
  if (!discharge || discharge.deletedAt) return 'deleted';
  if (discharge.dischargeType !== 'Fuga') return 'no_longer_fuga';
  return null;
};

export const registerFugaNotificationHost = (): (() => void) => {
  const token = Symbol('fuga-notification-host');
  hostTokens.add(token);
  return () => {
    hostTokens.delete(token);
    if (hostTokens.size === 0 && sessions.length > 0) {
      sessions = [];
      notifyListeners();
    }
  };
};

export const hasFugaNotificationHost = (): boolean => hostTokens.size > 0;

export const getFugaNotificationSessions = (): readonly FugaNotificationHostSession[] => sessions;

export const subscribeFugaNotificationHost = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/**
 * Opens or restores a shell-hosted Fuga notification session without discarding
 * any other patient's existing draft, minimizing all other sessions so at most
 * one Fuga dialog is expanded on screen at a time.
 */
export const openFugaNotificationModal = (
  dischargeItem: DischargeData,
  recordDate: string,
  nursesSignature = ''
): boolean => {
  if (!hasFugaNotificationHost()) return false;
  const key = buildSessionKey(recordDate, dischargeItem.id);
  const existingIndex = sessions.findIndex(session => session.key === key);
  const invalidationReason = resolveDischargeFugaInvalidation(dischargeItem);

  if (existingIndex >= 0) {
    sessions = sessions.map(session =>
      session.key === key
        ? {
            ...session,
            dischargeItem,
            nursesSignature: nursesSignature || session.nursesSignature,
            invalidationReason,
            minimized: false,
          }
        : {
            ...session,
            minimized: true,
          }
    );
  } else {
    sessions = [
      ...sessions.map(session => ({
        ...session,
        minimized: true,
      })),
      {
        key,
        dischargeItem,
        recordDate,
        nursesSignature,
        invalidationReason,
        minimized: false,
      },
    ];
  }

  notifyListeners();
  return true;
};

/**
 * Updates a hosted session's minimized state; restoring one session automatically
 * minimizes all other hosted Fuga sessions so restored drafts are never covered.
 */
export const setFugaNotificationSessionMinimized = (key: string, minimized: boolean): void => {
  let changed = false;
  const nextSessions = sessions.map(session => {
    const nextMinimized = session.key === key ? minimized : minimized ? session.minimized : true;
    if (nextMinimized === session.minimized) return session;
    changed = true;
    return { ...session, minimized: nextMinimized };
  });
  if (changed) {
    sessions = nextSessions;
    notifyListeners();
  }
};

/**
 * Synchronizes hosted Fuga sessions belonging to `record.date` so live census edits,
 * nurse signature updates, deletions, or discharge-type changes are retained even after
 * navigating to another census day.
 */
export const syncFugaNotificationSessionsFromRecord = (
  record: SyncableFugaRecord | null | undefined
): void => {
  if (!record || sessions.length === 0) return;

  let changed = false;
  const nextSignature = resolveShiftNurseSignature(record, 'night');
  const nextSessions = sessions.map(session => {
    if (session.recordDate !== record.date) {
      return session;
    }

    const match = record.discharges?.find(
      item => item.id === session.dischargeItem.id && !item.deletedAt
    );

    const nextInvalidation = resolveDischargeFugaInvalidation(match);
    const nextDischargeItem = match ?? session.dischargeItem;

    if (
      nextDischargeItem === session.dischargeItem &&
      nextSignature === session.nursesSignature &&
      nextInvalidation === session.invalidationReason
    ) {
      return session;
    }

    changed = true;
    return {
      ...session,
      dischargeItem: nextDischargeItem,
      nursesSignature: nextSignature,
      invalidationReason: nextInvalidation,
    };
  });

  if (changed) {
    sessions = nextSessions;
    notifyListeners();
  }
};

export const closeFugaNotificationSession = (key: string): void => {
  const next = sessions.filter(session => session.key !== key);
  if (next.length === sessions.length) return;
  sessions = next;
  notifyListeners();
};
