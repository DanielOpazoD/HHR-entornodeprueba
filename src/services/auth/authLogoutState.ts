import { clearPendingProfessionalIdentity } from '@/services/user-profile/sessionProfessionalIdentity';

const RECENT_MANUAL_LOGOUT_KEY = 'hhr_recent_manual_logout_v1';
const RECENT_MANUAL_LOGOUT_TTL_MS = 120_000;
const RECENT_INACTIVITY_LOGOUT_KEY = 'hhr_recent_inactivity_logout_v1';
const RECENT_INACTIVITY_LOGOUT_TTL_MS = 30 * 60 * 1000;

export const INACTIVITY_LOGOUT_NOTICE_MESSAGE =
  'Tu sesión se cerró automáticamente tras 60 minutos de inactividad. Inicia sesión nuevamente para continuar.';

type ManualLogoutState = {
  reason: 'manual';
  at: number;
};

const resolveSessionStorage = (): Storage | null => {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage ?? null;
  } catch {
    return null;
  }
};

const readManualLogoutState = (): ManualLogoutState | null => {
  try {
    const storage = resolveSessionStorage();
    if (!storage) return null;
    const raw = storage.getItem(RECENT_MANUAL_LOGOUT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ManualLogoutState>;
    if (parsed.reason !== 'manual' || typeof parsed.at !== 'number') {
      storage.removeItem(RECENT_MANUAL_LOGOUT_KEY);
      return null;
    }

    if (Date.now() - parsed.at > RECENT_MANUAL_LOGOUT_TTL_MS) {
      storage.removeItem(RECENT_MANUAL_LOGOUT_KEY);
      return null;
    }

    return { reason: 'manual', at: parsed.at };
  } catch {
    return null;
  }
};

export const markRecentManualLogout = (): void => {
  const payload: ManualLogoutState = {
    reason: 'manual',
    at: Date.now(),
  };
  try {
    resolveSessionStorage()?.setItem(RECENT_MANUAL_LOGOUT_KEY, JSON.stringify(payload));
  } catch {
    // Best-effort hint; a blocked store must never interrupt logout.
  }
};

export const hasRecentManualLogout = (): boolean => Boolean(readManualLogoutState());

export const clearRecentManualLogout = (): void => {
  try {
    resolveSessionStorage()?.removeItem(RECENT_MANUAL_LOGOUT_KEY);
  } catch {
    // Best-effort cleanup.
  }
};

export const markRecentInactivityLogout = (): void => {
  try {
    resolveSessionStorage()?.setItem(
      RECENT_INACTIVITY_LOGOUT_KEY,
      JSON.stringify({ reason: 'automatic', at: Date.now() })
    );
  } catch {
    // Best-effort hint; a blocked store must never interrupt logout.
  }
};

export const consumeRecentInactivityLogout = (): boolean => {
  try {
    const storage = resolveSessionStorage();
    if (!storage) return false;
    const raw = storage.getItem(RECENT_INACTIVITY_LOGOUT_KEY);
    if (!raw) return false;
    storage.removeItem(RECENT_INACTIVITY_LOGOUT_KEY);
    const parsed = JSON.parse(raw) as { reason?: unknown; at?: unknown };
    return (
      parsed.reason === 'automatic' &&
      typeof parsed.at === 'number' &&
      Date.now() - parsed.at <= RECENT_INACTIVITY_LOGOUT_TTL_MS
    );
  } catch {
    return false;
  }
};

/** A sign-in never waits longer than this for a logout of the same tab (its steps are bounded). */
const PENDING_LOGOUT_MAX_WAIT_MS = 5_000;
let pendingLogout: Promise<void> | null = null;
let logoutRevision = 0;
export const getLogoutRevision = (): number => logoutRevision;

/**
 * Marks a logout of this tab still under way: audit, Firebase sign-out and storage cleanup. A
 * sign-in started meanwhile would read the leaving session (user, generation) and be refused when
 * the cleanup changes them, or send that session's token (revoked after a password change).
 * Returns the function that marks the logout done; calling it again is harmless.
 */
export const beginPendingLogout = (): (() => void) => {
  logoutRevision += 1;
  clearPendingProfessionalIdentity();
  let finish: () => void = () => undefined;
  const done = new Promise<void>(resolve => {
    finish = resolve;
  });
  pendingLogout = done;
  return () => {
    finish();
    if (pendingLogout === done) pendingLogout = null;
  };
};

/** Resolves once this tab's logout, if any, has finished. */
export const waitForPendingLogout = async (): Promise<void> => {
  if (!pendingLogout) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    pendingLogout,
    new Promise<void>(resolve => {
      timer = setTimeout(resolve, PENDING_LOGOUT_MAX_WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
};
