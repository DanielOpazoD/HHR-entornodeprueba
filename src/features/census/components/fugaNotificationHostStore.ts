import type { DischargeData } from '@/types/domain/movements';

export interface FugaNotificationHostRequest {
  dischargeItem: DischargeData;
  recordDate: string;
  openSignal: number;
}

let activeRequest: FugaNotificationHostRequest | null = null;
let openSequence = 0;
const hostTokens = new Set<symbol>();
const listeners = new Set<() => void>();

const notifyListeners = () => {
  listeners.forEach(listener => listener());
};

export const registerFugaNotificationHost = (): (() => void) => {
  const token = Symbol('fuga-notification-host');
  hostTokens.add(token);
  return () => {
    hostTokens.delete(token);
    if (hostTokens.size === 0 && activeRequest !== null) {
      activeRequest = null;
      notifyListeners();
    }
  };
};

export const hasFugaNotificationHost = (): boolean => hostTokens.size > 0;

export const getFugaNotificationRequest = (): FugaNotificationHostRequest | null => activeRequest;

export const subscribeFugaNotificationHost = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/**
 * Opens the shell-hosted Fuga notification modal so a minimized draft survives
 * census day navigation and module switches. Returns false when no host is mounted
 * (e.g. isolated row unit tests), allowing the row to fall back to a local modal.
 */
export const openFugaNotificationModal = (
  dischargeItem: DischargeData,
  recordDate: string
): boolean => {
  if (!hasFugaNotificationHost()) return false;
  openSequence += 1;
  activeRequest = { dischargeItem, recordDate, openSignal: openSequence };
  notifyListeners();
  return true;
};

export const closeFugaNotificationModal = (): void => {
  if (activeRequest === null) return;
  activeRequest = null;
  notifyListeners();
};
