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
  openSignal: number;
  minimizeSignal: number;
}

interface SyncableFugaRecord extends DailyRecordStaffingState {
  date: string;
  discharges?: DischargeData[];
}

let sessions: FugaNotificationHostSession[] = [];
let signalSequence = 0;
const hostTokens = new Set<symbol>();
const listeners = new Set<() => void>();

const notifyListeners = () => {
  listeners.forEach(listener => listener());
};

const buildSessionKey = (recordDate: string, dischargeId: string): string =>
  `${recordDate}:${dischargeId}`;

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
 * any other patient's existing draft. Returns false when no host is mounted
 * (e.g. isolated row unit tests), letting the row fall back to a local modal.
 */
export const openFugaNotificationModal = (
  dischargeItem: DischargeData,
  recordDate: string,
  nursesSignature = ''
): boolean => {
  if (!hasFugaNotificationHost()) return false;
  signalSequence += 1;
  const key = buildSessionKey(recordDate, dischargeItem.id);
  const existingIndex = sessions.findIndex(session => session.key === key);

  if (existingIndex >= 0) {
    sessions = sessions.map(session =>
      session.key === key
        ? {
            ...session,
            dischargeItem,
            nursesSignature: nursesSignature || session.nursesSignature,
            invalidationReason: dischargeItem.deletedAt
              ? 'deleted'
              : dischargeItem.dischargeType !== 'Fuga'
                ? 'no_longer_fuga'
                : null,
            openSignal: signalSequence,
          }
        : {
            ...session,
            minimizeSignal: signalSequence,
          }
    );
  } else {
    sessions = [
      ...sessions.map(session => ({
        ...session,
        minimizeSignal: signalSequence,
      })),
      {
        key,
        dischargeItem,
        recordDate,
        nursesSignature,
        invalidationReason: null,
        openSignal: signalSequence,
        minimizeSignal: 0,
      },
    ];
  }

  notifyListeners();
  return true;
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

    let nextInvalidation: FugaSessionInvalidationReason = null;
    let nextDischargeItem = session.dischargeItem;
    if (!match) {
      nextInvalidation = 'deleted';
    } else if (match.dischargeType !== 'Fuga') {
      nextInvalidation = 'no_longer_fuga';
      nextDischargeItem = match;
    } else {
      nextInvalidation = null;
      nextDischargeItem = match;
    }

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
