import type { AuthUser } from '@/types/authRoleTypes';

const canUseE2EStorage = (): boolean =>
  typeof window !== 'undefined' &&
  !!window.localStorage &&
  (import.meta.env.VITE_E2E_MODE === 'true' ||
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1');

const readE2EStorageValue = (key: string): string | null =>
  canUseE2EStorage() ? window.localStorage.getItem(key) : null;

const consumeE2EStorageValue = (key: string): string | null => {
  const value = readE2EStorageValue(key);
  if (!value) return null;
  window.localStorage.removeItem(key);
  return value;
};

const consumeE2EStoredUser = (key: string, fallbackDisplayName: string): AuthUser | null => {
  const raw = consumeE2EStorageValue(key);
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as Partial<AuthUser>;
    if (!parsed.uid || !parsed.email) return null;
    return {
      uid: parsed.uid,
      email: parsed.email,
      displayName: parsed.displayName || fallbackDisplayName,
      photoURL: parsed.photoURL || null,
      role: parsed.role || 'viewer',
    };
  } catch {
    return null;
  }
};

export const consumeE2EPopupErrorCode = (): string | null =>
  consumeE2EStorageValue('hhr_e2e_popup_error_code');

export const consumeE2EPopupMockUser = (): AuthUser | null =>
  consumeE2EStoredUser('hhr_e2e_popup_success_user', 'E2E User');

export const consumeE2EPopupDelayMs = (): number => {
  const raw = consumeE2EStorageValue('hhr_e2e_popup_delay_ms');
  if (!raw) return 0;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 10_000) : 0;
};

export const readE2ERedirectMode = (): 'success' | 'error' | 'timeout' | null => {
  const mode = readE2EStorageValue('hhr_e2e_redirect_mode');
  return mode === 'success' || mode === 'error' || mode === 'timeout' ? mode : null;
};

export const consumeE2ERedirectPendingUser = (): AuthUser | null =>
  consumeE2EStoredUser('hhr_e2e_redirect_pending_user', 'E2E Redirect User');
