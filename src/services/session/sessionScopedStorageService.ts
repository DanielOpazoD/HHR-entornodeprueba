import { getTabOwnerKey } from '@/services/session/authoringSession';
import type { UserRole } from '@/types/authRoleTypes';
import { recordOperationalTelemetry } from '@/services/observability/operationalTelemetryRecorder';
import { clearOperationalTelemetryStore } from '@/services/observability/operationalTelemetryStore';
import { logger } from '@/services/utils/loggerService';
import { extractOperationalErrorName } from '@/services/observability/operationalError';
import {
  getLogoutGeneration,
  getSessionGeneration,
  hasActiveSessionStorageTransition,
  runSessionStorageTransition,
  SESSION_GENERATION_KEY,
  setSessionGeneration,
} from './sessionStorageTransition';
import {
  getStoredSessionOwnerKey,
  SESSION_CLEANUP_PENDING_KEY,
  SESSION_OWNER_KEY,
  setSessionCleanupFailed,
} from './sessionOwnerKey';

export { getStoredSessionOwnerKey };

let failedCleanupGeneration: string | null | undefined;
let pendingLocalAuthClosure: (() => Promise<void>) | undefined;

export const resolveSessionOwnerKey = (uid: string | null | undefined): string | null =>
  uid ? `user:${uid}` : null;

const setStoredSessionOwnerKey = (ownerKey: string | null): void => {
  if (typeof localStorage === 'undefined') {
    return;
  }

  if (!ownerKey) {
    localStorage.removeItem(SESSION_OWNER_KEY);
    return;
  }

  localStorage.setItem(SESSION_OWNER_KEY, ownerKey);
};

/**
 * localStorage keys that must survive logout because they hold
 * infrastructure state unrelated to the authenticated user.
 * Everything else prefixed with `hhr_` is cleared on session end.
 *
 * Whitelist approach: new keys are cleaned automatically unless
 * explicitly preserved here.
 */
const KEYS_SURVIVING_LOGOUT = new Set([
  // Transition metadata is removed only after every cleanup step succeeds.
  SESSION_OWNER_KEY,
  SESSION_GENERATION_KEY,
  SESSION_CLEANUP_PENDING_KEY,
  'hhr_app_version',
  'hhr_firebase_config',
  'hhr_storage_auto_recovery_attempted_v1',
  'hhr_storage_persistent_fallback_count_v1',
  'hhr_feature_flags',
  'hhr:active-features:v1',
  'hhr_chunk_reload_count',
  // Device view preferences (no user identity or patient data).
  'hhr_audit_trail_view_v1',
]);

const AUDIT_CONNECTION_KEY = 'hhr_audit_connection_v1';

/**
 * Keep the staff connection record across logout only when an offline/bootstrap
 * logout left a `pendingEnd` marker waiting for the next sign-in to emit it.
 * Otherwise remove it so no staff identity/IP remains in localStorage on shared PCs.
 */
const hasPendingAuditConnectionEnd = (): boolean => {
  if (typeof localStorage === 'undefined') return false;
  try {
    const raw = localStorage.getItem(AUDIT_CONNECTION_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { pendingEnd?: unknown } | null;
    return Boolean(
      parsed &&
      typeof parsed === 'object' &&
      typeof parsed.pendingEnd === 'string' &&
      parsed.pendingEnd.length > 0
    );
  } catch {
    return false;
  }
};

/**
 * Key families that survive logout. Undelivered audit connection events (one key each, see
 * auditConnectionOutbox) must outlive the session that recorded them.
 */
const KEY_PREFIXES_SURVIVING_LOGOUT = ['hhr_audit_connection_outbox_v1:'];

const survivesLogout = (key: string): boolean =>
  KEYS_SURVIVING_LOGOUT.has(key) ||
  (key === AUDIT_CONNECTION_KEY && hasPendingAuditConnectionEnd()) ||
  KEY_PREFIXES_SURVIVING_LOGOUT.some(prefix => key.startsWith(prefix));

/** sessionStorage keys that must survive logout (bootstrap coordination). */
const SESSION_KEYS_SURVIVING_LOGOUT = new Set([
  'hhr_bootstrap_recovery_v1',
  'hhr_bootstrap_storage_repair_v1',
  'hhr_recent_manual_logout_v1',
  'hhr_recent_inactivity_logout_v1',
]);

import { purgePrivateStorageObjectsFromCaches } from '@/services/pwa/privateStorageObjectCache';

/** Legacy unprefixed localStorage keys that should also be shed on logout. */
const LEGACY_KEYS_CLEARED_ON_LOGOUT = [
  'MIGRATION_V1_PATIENT_MASTER',
  'criticalErrors',
  'censusEmailRecipients',
  'censusEmailActiveRecipientListId',
  'cie10_ai_cache',
  'hanga_roa_hospital_data',
  'hanga_roa_audit_logs',
  'operationalTelemetryEvents',
];

const isHhrScopedStorageKey = (key: string): boolean =>
  key.startsWith('hhr_') ||
  key.startsWith('hhr:') ||
  key.startsWith('hhr.') ||
  key.startsWith('hhr-');

const clearUserScopedLocalStorage = (): void => {
  if (typeof localStorage === 'undefined') return;
  const keysToRemove: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key && isHhrScopedStorageKey(key) && !survivesLogout(key)) {
      keysToRemove.push(key);
    }
  }
  keysToRemove.forEach(key => localStorage.removeItem(key));
  LEGACY_KEYS_CLEARED_ON_LOGOUT.forEach(key => localStorage.removeItem(key));
  clearOperationalTelemetryStore();
};

const clearUserScopedSessionStorage = (): void => {
  if (typeof sessionStorage === 'undefined') return;
  const keysToRemove: string[] = [];
  for (let i = 0; i < sessionStorage.length; i++) {
    const key = sessionStorage.key(i);
    if (key && isHhrScopedStorageKey(key) && !SESSION_KEYS_SURVIVING_LOGOUT.has(key)) {
      keysToRemove.push(key);
    }
  }
  keysToRemove.forEach(key => sessionStorage.removeItem(key));
};

const clearSensitiveSessionState = async (ownerKey: string | null): Promise<void> => {
  const results = await Promise.allSettled([
    Promise.resolve().then(async () => {
      const { clearSessionDailyRecords } = await import('./sessionSyncQueuePreservation');
      await clearSessionDailyRecords(ownerKey);
    }),
    Promise.resolve().then(clearUserScopedLocalStorage),
    Promise.resolve().then(clearUserScopedSessionStorage),
    Promise.resolve().then(() => logger.clearEntries()),
    Promise.resolve().then(async () => {
      if (typeof caches !== 'undefined') {
        await purgePrivateStorageObjectsFromCaches(caches);
      }
    }),
  ]);
  const failures = results.filter(result => result.status === 'rejected');
  if (failures.length)
    throw new AggregateError(
      failures.map(result => result.reason),
      'Session cleanup failed'
    );
};

// The queue's ownership record, kept here: importing the queue would load Firestore at startup.
const recordSyncQueueOwnershipTelemetry = (
  operation: 'session_owner_changed',
  context: Record<string, unknown>
): void => {
  recordOperationalTelemetry({
    category: 'sync',
    operation,
    status: 'degraded',
    runtimeState: 'recoverable',
    issues: [
      'La cola de sincronizacion actualizo su ownership local para mantener aislamiento entre sesiones.',
    ],
    context: {
      ownerKey: getTabOwnerKey(),
      ...context,
    },
  });
};

/**
 * Synchronous fast-path for same-owner refreshes and token re-emissions when no
 * logout or cleanup transition is pending. Avoids an unnecessary async storage-lock
 * hop and intermediate `authenticating` flash while preserving full cross-user
 * isolation whenever ownership, pending cleanup, or an active transition differs.
 */
export const tryReconcileSameSessionOwnerSync = (ownerKey: string, role?: UserRole): boolean => {
  if (
    pendingLocalAuthClosure ||
    failedCleanupGeneration !== undefined ||
    hasActiveSessionStorageTransition() ||
    typeof localStorage === 'undefined'
  ) {
    return false;
  }

  try {
    if (localStorage.getItem(SESSION_CLEANUP_PENDING_KEY)) {
      return false;
    }
    const previousOwnerKey = getStoredSessionOwnerKey();
    if (previousOwnerKey !== ownerKey) {
      return false;
    }
    const generation = localStorage.getItem(SESSION_GENERATION_KEY);
    if (!generation) {
      return false;
    }
    setSessionGeneration(generation, ownerKey, role);
    setSessionCleanupFailed(false);
    return true;
  } catch {
    return false;
  }
};

export const reconcileAuthorizedSessionOwner = (
  ownerKey: string,
  role?: UserRole
): Promise<void> => {
  if (tryReconcileSameSessionOwnerSync(ownerKey, role)) {
    return Promise.resolve();
  }
  return runSessionStorageTransition(async () => {
    if (pendingLocalAuthClosure) {
      await pendingLocalAuthClosure();
      // The authorized event that initiated this admission predates the retried
      // sign-out. It must not reauthorize that same Firebase session.
      throw new Error('Previous session closed; authenticate again');
    }
    if (failedCleanupGeneration !== undefined) clearUserScopedSessionStorage();
    const previousOwnerKey = getStoredSessionOwnerKey();
    if (
      failedCleanupGeneration === localStorage.getItem(SESSION_GENERATION_KEY) ||
      localStorage.getItem(SESSION_CLEANUP_PENDING_KEY) ||
      (previousOwnerKey && previousOwnerKey !== ownerKey)
    ) {
      setSessionCleanupFailed(true);
      localStorage.setItem(SESSION_CLEANUP_PENDING_KEY, '1');
      await clearSensitiveSessionState(previousOwnerKey);
      localStorage.removeItem(SESSION_CLEANUP_PENDING_KEY);
      localStorage.removeItem(SESSION_GENERATION_KEY);
    }
    setStoredSessionOwnerKey(ownerKey);
    const generation = localStorage.getItem(SESSION_GENERATION_KEY) || crypto.randomUUID();
    localStorage.setItem(SESSION_GENERATION_KEY, generation);
    setSessionGeneration(generation, ownerKey, role);
    failedCleanupGeneration = undefined;
    setSessionCleanupFailed(false);
    try {
      const { purgeExpiredRetainedSyncQueueTasks } = await import('./sessionSyncQueuePreservation');
      const purgedCount = await purgeExpiredRetainedSyncQueueTasks();
      void import('@/services/storage/sync/cudyrArchiveOutbox')
        .then(module => module.drainCudyrArchiveOutbox())
        .catch(() => undefined);
      if (purgedCount > 0) {
        recordOperationalTelemetry({
          category: 'sync',
          operation: 'retained_sync_queue_ttl_purge',
          status: 'degraded',
          runtimeState: 'recoverable',
          issues: [
            `Se purgaron ${purgedCount} tarea(s) retenida(s) de sesiones cerradas tras superar 72 h.`,
          ],
          context: { purgedCount },
        });
      }
    } catch (error) {
      // Best-effort TTL hygiene on session admission; never blocks sign-in, but stays observable.
      recordOperationalTelemetry({
        category: 'sync',
        operation: 'retained_sync_queue_ttl_purge',
        status: 'degraded',
        runtimeState: 'recoverable',
        issues: [
          error instanceof Error
            ? `No se pudo depurar la cola retenida de sesiones cerradas: ${error.message}`
            : 'No se pudo depurar la cola retenida de sesiones cerradas.',
        ],
      });
    }
    if (!previousOwnerKey || previousOwnerKey === ownerKey) return;
    recordSyncQueueOwnershipTelemetry('session_owner_changed', {
      previousOwnerKey,
      nextOwnerKey: ownerKey,
    });
    recordOperationalTelemetry({
      category: 'auth',
      operation: 'session_owner_changed_cleanup',
      status: 'degraded',
      runtimeState: 'recoverable',
      issues: [
        'Se limpió el estado local sensible al detectar un cambio de usuario en este navegador.',
      ],
      context: {
        previousOwnerKey,
        nextOwnerKey: ownerKey,
      },
    });
  });
};

export const clearSessionScopedClientState = (
  reason: 'manual' | 'automatic',
  closeLocalAuth: () => Promise<void> = async () => {},
  expectedGeneration: string | null = getLogoutGeneration()
): Promise<void> => {
  let authClosure: Promise<void> | undefined;
  const attemptLocalAuthClosure = async () => {
    try {
      await closeLocalAuth();
      pendingLocalAuthClosure = undefined;
    } catch (error) {
      pendingLocalAuthClosure = attemptLocalAuthClosure;
      throw error;
    }
  };
  const closeOnce = () => (authClosure ??= Promise.resolve().then(attemptLocalAuthClosure));
  return runSessionStorageTransition(async () => {
    // A queued logout from an older tab must not touch an admitted replacement.
    if (getSessionGeneration() && getSessionGeneration() !== expectedGeneration) return;
    let currentGeneration: string | null;
    let ownerKey: string | null;
    try {
      currentGeneration = localStorage.getItem(SESSION_GENERATION_KEY);
      ownerKey = getStoredSessionOwnerKey();
    } catch (error) {
      // Unverifiable shared ownership is not permission to erase another
      // document's data. Still attempt both document-local cleanup backends.
      await Promise.allSettled([
        closeOnce(),
        Promise.resolve().then(clearUserScopedSessionStorage),
      ]);
      throw error;
    }
    if (currentGeneration && currentGeneration !== expectedGeneration) {
      // Another document owns the new session. Close only this old document's
      // Firebase/sessionStorage copy, never the shared clinical stores.
      const localResults = await Promise.allSettled([
        closeOnce(),
        Promise.resolve().then(clearUserScopedSessionStorage),
      ]);
      const localFailures = localResults.filter(result => result.status === 'rejected');
      if (localFailures.length)
        throw new AggregateError(
          localFailures.map(result => result.reason),
          'Local session cleanup failed'
        );
      setSessionGeneration(null);
      return;
    }
    let metadataError: unknown;
    try {
      localStorage.setItem(SESSION_CLEANUP_PENDING_KEY, '1');
    } catch (error) {
      metadataError = error;
    }
    const results = await Promise.allSettled([
      closeOnce(),
      // A second tab still needs its own sessionStorage/auth cleanup, but shared
      // records already cleared by the first tab need not be deleted again.
      ownerKey || currentGeneration || expectedGeneration === null
        ? clearSensitiveSessionState(ownerKey)
        : Promise.resolve().then(clearUserScopedSessionStorage),
    ]);
    const failures = results.filter(result => result.status === 'rejected');
    if (failures.length)
      throw new AggregateError(
        failures.map(result => result.reason),
        'Session cleanup failed'
      );
    setStoredSessionOwnerKey(null);
    localStorage.removeItem(SESSION_GENERATION_KEY);
    localStorage.removeItem(SESSION_CLEANUP_PENDING_KEY);
    setSessionGeneration(null);
    failedCleanupGeneration = undefined;
    setSessionCleanupFailed(false);
    if (metadataError) throw metadataError;
  }).catch(async error => {
    failedCleanupGeneration = expectedGeneration;
    setSessionCleanupFailed(true);
    const errorName = extractOperationalErrorName(error);
    recordOperationalTelemetry({
      category: 'auth',
      operation: 'session_cleanup_failed',
      status: 'failed',
      runtimeState: 'blocked',
      issues: ['La limpieza de la sesión quedó pendiente; no se confirma un cierre completo.'],
      context: { logoutReason: reason, ...(errorName ? { errorName } : {}) },
    });
    // Blocked Web Storage must not leave Firebase signed in. Admission still
    // fails closed until shared storage can be prepared successfully.
    await closeOnce().catch(() => undefined);
    throw error;
  });
};
