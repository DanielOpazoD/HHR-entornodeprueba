import { postExtensionMessage } from '@/services/transport/postExtensionMessage';
import type { UserRole } from '@/types/authRoleTypes';

// The browser lock covers shared IndexedDB/localStorage; the promise queue is
// also needed in a single document (and in runtimes without Web Locks).
let pending: Promise<unknown> = Promise.resolve();
export const SESSION_GENERATION_KEY = 'hhr_session_generation_v1';
let admittedGeneration: string | null = null;
let admittedOwner: string | null = null;
let admittedRole: UserRole | undefined;

/** Owner admitted by this document, never the shared key another tab can replace. */
export const getSessionOwner = (): string | null => admittedOwner;
export const getSessionWriterRole = (): UserRole | undefined => admittedRole;

export const getSessionGeneration = (): string | null => admittedGeneration;
export const matchesActiveSessionGeneration = (
  expectedGeneration: string | null | undefined
): boolean =>
  !expectedGeneration || !admittedGeneration || admittedGeneration === expectedGeneration;
export const getLogoutGeneration = (): string | null => {
  // A bootstrap document has not admitted an owner yet. Shared storage may
  // already belong to a replacement in another tab; it is not local proof.
  return admittedGeneration;
};
type SessionChangeListener = (generation: string | null) => void;
const sessionChangeListeners = new Set<SessionChangeListener>();
let sessionEpoch = 0;

/** Admissions and logouts this document has seen: the key for anything remembered per person. */
export const getSessionEpoch = (): number => sessionEpoch;

/**
 * Whether this tab still shows the person it showed when the guard was taken: for a result that is
 * only displayed here. A component passes the epoch it rendered with (useSessionEpoch()), so an
 * action started before React re-rendered after a change is refused too. Anything written or
 * stored uses guardAuthoringSession() instead.
 */
export const sessionEpochGuard = (epoch: number = sessionEpoch): (() => boolean) => {
  return () => sessionEpoch === epoch;
};

/**
 * The one place to learn that the Eloísa session changed. Listeners run synchronously, before the
 * window message the extension bridge reads, so nothing remembered for the previous person
 * outlives the change by even a tick. Nobody else listens to that message.
 */
export const onSessionChange = (listener: SessionChangeListener): (() => void) => {
  sessionChangeListeners.add(listener);
  return () => {
    sessionChangeListeners.delete(listener);
  };
};

export const setSessionGeneration = (
  generation: string | null,
  owner: string | null = null,
  role?: UserRole
): void => {
  admittedRole = generation && owner ? role : undefined;
  if (admittedGeneration === generation && admittedOwner === owner) return;
  admittedOwner = generation ? owner : null;
  admittedGeneration = generation;
  sessionEpoch += 1;
  for (const listener of sessionChangeListeners) {
    // A listener that moved the session on again has already notified everyone with the newer
    // generation; the older one must not reach the remaining listeners afterwards.
    if (admittedGeneration !== generation) break;
    try {
      listener(generation);
    } catch {
      // A listener that fails must not stop the others, nor the admission itself.
    }
  }
  if (typeof window !== 'undefined') {
    postExtensionMessage({ type: 'HHR_RAYEN_SESSION_CHANGED' });
  }
};

let activeTransitions = 0;

export const hasActiveSessionStorageTransition = (): boolean => activeTransitions > 0;

export const runSessionStorageTransition = <T>(operation: () => Promise<T>): Promise<T> => {
  activeTransitions += 1;
  const result = pending
    .then(() => {
      if (typeof navigator !== 'undefined' && navigator.locks?.request) {
        return navigator.locks.request('hhr-session-storage-transition', operation);
      }
      return operation();
    })
    .finally(() => {
      activeTransitions = Math.max(0, activeTransitions - 1);
    });
  pending = result.catch(() => undefined);
  return result;
};
