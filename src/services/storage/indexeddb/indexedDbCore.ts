import type { IndexedDbDatabaseLike } from './indexedDbContracts';
import { HangaRoaDatabase } from './indexedDbDatabase';
import { createMockDatabase } from './indexedDbMockFactory';
import {
  attachIndexedDbWarningBindings,
  createIndexedDbDatabaseOrFallback,
  getIndexedDbRecoveryBudgetSnapshot,
  INDEXED_DB_OPEN_TIMEOUT_MS,
  INDEXED_DB_RECOVERY_RETRY_DELAYS_MS,
  MAX_BACKGROUND_RECOVERY_ATTEMPTS,
  recordIndexedDbRecoveryFailure,
  recordIndexedDbRecoveryNotice,
  recoverIndexedDbInitialOpenRuntimeFailure,
  restoreIndexedDbFromMockFallback,
} from './indexedDbRecovery';
import {
  attachIndexedDbResumeWakeup,
  buildLocalPersistenceRuntimeSnapshot,
  isDatabaseInFallbackMode as readDatabaseFallbackMode,
  openIndexedDbWithRetries,
  resolveIndexedDbOpenHealth,
  resolveIndexedDbRecoveryDelay,
  runIndexedDbOperationWithTimeout,
  setDatabaseFallbackMode,
  subscribeDatabaseFallbackMode as subscribeDatabaseFallbackModeState,
  waitForIndexedDbOpenResolution,
  type LocalPersistenceRuntimeSnapshot,
} from './indexedDbCoreSupport';

const INDEXED_DB_OPEN_HEALTH_TTL_MS = 30_000;

let db: IndexedDbDatabaseLike;
let isOpening = false;
let inFlightOpenPromise: Promise<void> | null = null;
let lastVerifiedOpenAt = 0;
let lastVerifiedDb: IndexedDbDatabaseLike | null = null;
let recoveryRetryTimer: ReturnType<typeof setTimeout> | null = null;
let backgroundRecoveryAttempts = 0;
const emittedIndexedDbWarnings = new Set<string>();

const setUsingMock = (nextValue: boolean) => {
  setDatabaseFallbackMode(nextValue);
};

const invalidateVerifiedOpenHealth = () => {
  lastVerifiedOpenAt = 0;
  lastVerifiedDb = null;
};

const resetBackgroundRecoveryTimer = () => {
  backgroundRecoveryAttempts = 0;
  if (recoveryRetryTimer) clearTimeout(recoveryRetryTimer);
  recoveryRetryTimer = null;
};

const scheduleBackgroundRecoveryRetry = () => {
  if (recoveryRetryTimer || typeof window === 'undefined') return;
  if (backgroundRecoveryAttempts >= MAX_BACKGROUND_RECOVERY_ATTEMPTS) {
    recordIndexedDbRecoveryNotice(
      'indexeddb_recovery_stopped',
      'Se detuvo la recuperacion en segundo plano de IndexedDB.',
      { attempts: MAX_BACKGROUND_RECOVERY_ATTEMPTS, ...getIndexedDbRecoveryBudgetSnapshot() },
      'recoverable'
    );
    return;
  }
  backgroundRecoveryAttempts += 1;
  const scheduledDelayMs = resolveIndexedDbRecoveryDelay(
    backgroundRecoveryAttempts,
    INDEXED_DB_RECOVERY_RETRY_DELAYS_MS
  );
  recoveryRetryTimer = setTimeout(() => {
    recoveryRetryTimer = null;
    void ensureDbReady({ allowRecoveryWhenMock: true });
  }, scheduledDelayMs);
  recordIndexedDbRecoveryNotice(
    'indexeddb_recovery_retry_scheduled',
    'Se programo un nuevo intento de recuperacion de IndexedDB.',
    {
      attempt: backgroundRecoveryAttempts,
      scheduledDelayMs,
      ...getIndexedDbRecoveryBudgetSnapshot(),
    },
    'retryable'
  );
};

const attachDatabaseEvents = (database: IndexedDbDatabaseLike) => {
  attachIndexedDbWarningBindings(
    database,
    () => readDatabaseFallbackMode(),
    emittedIndexedDbWarnings
  );
  if (typeof database.on === 'function') {
    database.on('close', invalidateVerifiedOpenHealth);
  }
};

const initializeDatabase = () => {
  const outcome = createIndexedDbDatabaseOrFallback({
    createDatabase: () => new HangaRoaDatabase(),
    createMockDatabase,
    attachDatabaseEvents,
  });

  db = outcome.database;
  setUsingMock(outcome.fallbackMode);
};

const resetIndexedDbRecoveryTracking = () => {
  resetBackgroundRecoveryTimer();
  emittedIndexedDbWarnings.clear();
};

initializeDatabase();

attachIndexedDbResumeWakeup({
  isFallbackMode: () => readDatabaseFallbackMode(),
  onInvalidateHealth: invalidateVerifiedOpenHealth,
  onForegroundFallbackRecover: () => {
    resetBackgroundRecoveryTimer();
    void ensureDbReady({ allowRecoveryWhenMock: true, forceHealthCheck: true });
  },
});

interface EnsureDbReadyOptions {
  allowRecoveryWhenMock?: boolean;
  forceHealthCheck?: boolean;
}

export type { LocalPersistenceRuntimeSnapshot };

export const ensureDbReady = async (options: EnsureDbReadyOptions = {}): Promise<void> => {
  const { allowRecoveryWhenMock = false, forceHealthCheck = false } = options;

  if (forceHealthCheck) {
    invalidateVerifiedOpenHealth();
  }

  if (readDatabaseFallbackMode()) {
    if (!allowRecoveryWhenMock) return;
    const recoveryOutcome = restoreIndexedDbFromMockFallback({
      currentDatabase: db,
      createDatabase: () => new HangaRoaDatabase(),
      attachDatabaseEvents,
      recordRecoveryFailure: recordIndexedDbRecoveryFailure,
    });

    db = recoveryOutcome.database;
    setUsingMock(recoveryOutcome.fallbackMode);

    if (recoveryOutcome.fallbackMode) {
      invalidateVerifiedOpenHealth();
      scheduleBackgroundRecoveryRetry();
      return;
    }
    invalidateVerifiedOpenHealth();
  }

  if (
    db.isOpen() &&
    db === lastVerifiedDb &&
    Date.now() - lastVerifiedOpenAt < INDEXED_DB_OPEN_HEALTH_TTL_MS
  ) {
    return;
  }

  const openHealth = await resolveIndexedDbOpenHealth(db);
  if (openHealth === 'ready') {
    lastVerifiedDb = db;
    lastVerifiedOpenAt = Date.now();
    return;
  }
  invalidateVerifiedOpenHealth();

  if (openHealth === 'closed') {
    recordIndexedDbRecoveryNotice(
      'indexeddb_database_closed',
      'Se detecto cierre inesperado de IndexedDB; se intentara reabrir.',
      { errorName: 'DatabaseClosedError', ...getIndexedDbRecoveryBudgetSnapshot() },
      'retryable'
    );
  }

  if (isOpening) {
    const waitOutcome = await waitForIndexedDbOpenResolution({
      isOpening: () => isOpening,
      isDbOpen: () => db.isOpen(),
      isUsingMock: () => readDatabaseFallbackMode(),
      inFlightOpenPromise: inFlightOpenPromise ?? undefined,
    });
    if (waitOutcome === 'stalled') {
      recordIndexedDbRecoveryNotice(
        'indexeddb_open_stalled',
        'La apertura de IndexedDB excedio el tiempo esperado; se activo fallback.',
        { waitedMs: 5000, ...getIndexedDbRecoveryBudgetSnapshot() },
        'recoverable'
      );
      setUsingMock(true);
      invalidateVerifiedOpenHealth();
    }
    return;
  }

  isOpening = true;
  const openTask = (async () => {
    try {
      let openOutcome: { database: IndexedDbDatabaseLike; fallbackMode: boolean };
      try {
        await openIndexedDbWithRetries({
          open: () =>
            runIndexedDbOperationWithTimeout(
              () => db.open(),
              INDEXED_DB_OPEN_TIMEOUT_MS,
              'IndexedDB open timeout'
            ),
          retryDelays: INDEXED_DB_RECOVERY_RETRY_DELAYS_MS,
        });
        openOutcome = { database: db, fallbackMode: false };
      } catch (error: unknown) {
        openOutcome = await recoverIndexedDbInitialOpenRuntimeFailure({ error, database: db });
      }

      db = openOutcome.database;
      setUsingMock(openOutcome.fallbackMode);
      if (readDatabaseFallbackMode()) {
        invalidateVerifiedOpenHealth();
        scheduleBackgroundRecoveryRetry();
      } else {
        lastVerifiedDb = db;
        lastVerifiedOpenAt = Date.now();
        resetIndexedDbRecoveryTracking();
      }
    } finally {
      isOpening = false;
    }
  })();
  inFlightOpenPromise = openTask;
  try {
    await openTask;
  } finally {
    if (inFlightOpenPromise === openTask) {
      inFlightOpenPromise = null;
    }
  }
};

export const isIndexedDBAvailable = (): boolean => typeof indexedDB !== 'undefined';

export const isDatabaseInFallbackMode = (): boolean => readDatabaseFallbackMode();

export const subscribeDatabaseFallbackMode = (
  listener: (fallbackMode: boolean) => void
): (() => void) => subscribeDatabaseFallbackModeState(listener);

export const getLocalPersistenceRuntimeSnapshot = (): LocalPersistenceRuntimeSnapshot =>
  buildLocalPersistenceRuntimeSnapshot({
    indexedDbAvailable: isIndexedDBAvailable(),
    isUsingMock: readDatabaseFallbackMode(),
  });

export { db as hospitalDB };
export { createMockDatabase } from './indexedDbMockFactory';
export { HangaRoaDatabase } from './indexedDbDatabase';
