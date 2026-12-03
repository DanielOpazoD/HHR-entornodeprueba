import { firebaseEnvironmentPolicyLogger } from '@/services/firebase-runtime/firebaseRuntimeLoggers';

export type FirestoreLocalCacheMode = 'memory' | 'persistent-single-tab' | 'persistent-multi-tab';

export const shouldUseSingleTabFirestoreCache = () => {
  if (typeof window === 'undefined') return false;

  return import.meta.env.VITE_FIRESTORE_FORCE_SINGLE_TAB_CACHE === 'true';
};

/**
 * Resolves the Firestore SDK local cache policy.
 *
 * Defaults to `memory` because HHR persists clinical offline data, drafts,
 * catalogs, audit logs and the sync outbox in Dexie (`HangaRoaDB`), while
 * Firestore listeners/reads require server-confirmed snapshots. Skipping
 * Firestore's separate multi-tab IndexedDB persistence removes ~300–450 ms of
 * startup lease/sequence negotiation before the first `Listen/channel` and
 * avoids leaving a shadow PHI store outside Dexie's session cleanup.
 *
 * Operators can still opt back into persistent IndexedDB cache via
 * `VITE_FIRESTORE_LOCAL_CACHE=persistent` (or legacy
 * `VITE_FIRESTORE_FORCE_SINGLE_TAB_CACHE=true`).
 */
export const resolveFirestoreLocalCacheMode = (): FirestoreLocalCacheMode => {
  if (typeof window === 'undefined') return 'memory';

  const configuredMode = import.meta.env.VITE_FIRESTORE_LOCAL_CACHE?.trim().toLowerCase();
  if (configuredMode === 'memory') {
    return 'memory';
  }
  if (configuredMode === 'persistent') {
    return shouldUseSingleTabFirestoreCache() ? 'persistent-single-tab' : 'persistent-multi-tab';
  }
  if (shouldUseSingleTabFirestoreCache()) {
    return 'persistent-single-tab';
  }
  return 'memory';
};

export const parseEmulatorHost = (rawHost: string): { host: string; port: number } | null => {
  const [host, portRaw] = rawHost.split(':');
  const port = Number(portRaw);
  if (!host || !Number.isFinite(port)) return null;
  return { host, port };
};

export const decodeBase64 = (rawValue: string) => {
  const value = rawValue?.trim();
  if (!value) return '';

  const normalized = value
    .replace(/\s+/g, '')
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(value.length / 4) * 4, '=');

  try {
    if (typeof atob === 'function') {
      return atob(normalized);
    }

    return Buffer.from(normalized, 'base64').toString('utf-8');
  } catch (error) {
    firebaseEnvironmentPolicyLogger.warn(
      'Firebase API key could not be decoded from base64:',
      error
    );
    return '';
  }
};

export const readDevFirebaseApiKey = (): string => {
  const encodedKey = import.meta.env.VITE_FIREBASE_API_KEY_B64 || '';
  const plainKey = import.meta.env.VITE_FIREBASE_API_KEY || '';
  return encodedKey ? decodeBase64(encodedKey) : plainKey;
};
