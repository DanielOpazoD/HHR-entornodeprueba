/**
 * Audit Utilities
 * Handles user identification for audit logs.
 */

import { auditUtilsLogger } from '@/services/admin/adminLoggers';
import { defaultAuthRuntime } from '@/services/firebase-runtime/authRuntime';

// ============================================================================
// User Identification
// ============================================================================

const USER_EMAIL_CACHE_KEY = 'hhr_audit_user_email_cache';

const resolveCurrentUser = () => defaultAuthRuntime.getCurrentUser();

const getLocalStorage = (): Storage | undefined => {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
};

const safeStorageGet = (storage: Storage | undefined, key: string): string | null => {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
};

const safeStorageSet = (storage: Storage | undefined, key: string, value: string): void => {
  if (!storage) return;
  try {
    storage.setItem(key, value);
  } catch {
    // Storage may be unavailable or full in hardened/private browsers.
  }
};

/**
 * Get current user email with robust fallbacks
 * Priority: auth.email → cached email → displayName → uid → anonymous
 */
export const getCurrentUserEmail = (): string => {
  try {
    const user = resolveCurrentUser();
    const browserStorage = getLocalStorage();

    if (user?.email) {
      safeStorageSet(browserStorage, USER_EMAIL_CACHE_KEY, user.email);
      return user.email;
    }

    const cached = safeStorageGet(browserStorage, USER_EMAIL_CACHE_KEY);
    if (cached) return cached;

    if (user?.displayName) return user.displayName;
    if (user?.uid) return user.uid;

    return 'anonymous_user';
  } catch (e) {
    auditUtilsLogger.warn('Failed to resolve current user info', e);
    return 'system_context';
  }
};

/**
 * Get user display name if available
 */
export interface AuditSessionIdentity {
  uid: string;
  email?: string;
  displayName?: string;
}

/** The signed-in Firebase user exactly as authenticated: no cached or fallback values. */
export const getCurrentAuditSession = (): AuditSessionIdentity | null => {
  try {
    const user = resolveCurrentUser();
    if (!user?.uid) return null;
    return {
      uid: user.uid,
      email: user.email || undefined,
      displayName: user.displayName || undefined,
    };
  } catch (_e) {
    return null;
  }
};

/** Whether `actor` (an email or a uid) names the signed-in user. */
export const isAuditSessionActor = (actor: string, session: AuditSessionIdentity): boolean =>
  actor === session.uid ||
  (Boolean(session.email) && actor.toLowerCase() === session.email?.toLowerCase());

/**
 * Get Firebase UID
 */
export const getCurrentUserUid = (): string | undefined => {
  try {
    return resolveCurrentUser()?.uid || undefined;
  } catch (_e) {
    return undefined;
  }
};
