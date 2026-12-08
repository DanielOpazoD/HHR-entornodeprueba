import { createIndexedDbBackgroundRecoveryScheduler } from './indexedDbBackgroundRecoveryScheduler';
import type { IndexedDbDatabaseLike } from './indexedDbContracts';
import { HangaRoaDatabase } from './indexedDbDatabase';
import { attachIndexedDbWarningBindings } from './indexedDbWarningBindings';
import { recordIndexedDbRecoveryNotice } from './indexedDbRecoveryController';
import { attachIndexedDbResumeWakeup, resolveIndexedDbOpenHealth } from './indexedDbCoreSupport';
import { getIndexedDbRecoveryBudgetSnapshot } from './indexedDbRecoveryBudgets';
import {
  buildLocalPersistenceRuntimeSnapshot,
  type LocalPersistenceRuntimeSnapshot,
} from './indexedDbRuntimeModeController';
import {
  initializeIndexedDbDatabase,
  runFreshOpenAttempt,
  runMockFallbackRecovery,
  runOpeningWaitFlow,
} from './indexedDbCoreFlows';

const INDEXED_DB_OPEN_HEALTH_TTL_MS = 30_000;

let db: IndexedDbDatabaseLike;
let isUsingMock = false;
let isOpening = false;
let inFlightOpenPromise: Promise<void> | null = null;
let lastVerifiedOpenAt = 0;
let lastVerifiedDb: IndexedDbDatabaseLike | null = null;
const emittedIndexedDbWarnings = new Set<string>();
const fallbackModeListeners = new Set<(fallbackMode: boolean) => void>();

const setUsingMock = (nextValue: boolean) => {
  if (isUsingMock === nextValue) {
    return;
  }
  isUsingMock = nextValue;
  fallbackModeListeners.forEach(listener => {
    try {
      listener(isUsingMock);
    } catch {
      // Ignore subscriber errors so persistence recovery keeps running.
    }
  });
};

const invalidateVerifiedOpenHealth = () => {
  lastVerifiedOpenAt = 0;
  lastVerifiedDb = null;
};

const backgroundRecoveryScheduler = createIndexedDbBackgroundRecoveryScheduler({
  onRetry: () => {
    void ensureDbReady({ allowRecoveryWhenMock: true });
  },
});

const attachDatabaseEvents = (database: IndexedDbDatabaseLike) => {
  attachIndexedDbWarningBindings(database, () => isUsingMock, emittedIndexedDbWarnings);
  if (typeof database.on === 'function') {
    database.on('close', invalidateVerifiedOpenHealth);
  }
};

const initializeDatabase = () => {
  const outcome = initializeIndexedDbDatabase({
    createDatabase: () => new HangaRoaDatabase(),
    attachDatabaseEvents,
  });

  db = outcome.database;
  setUsingMock(outcome.fallbackMode);
};

const resetIndexedDbRecoveryTracking = () => {
  backgroundRecoveryScheduler.reset();
  emittedIndexedDbWarnings.clear();
};

initializeDatabase();

attachIndexedDbResumeWakeup({
  isFallbackMode: () => isUsingMock,
  onInvalidateHealth: invalidateVerifiedOpenHealth,
  onForegroundFallbackRecover: () => {
    backgroundRecoveryScheduler.reset();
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

  if (isUsingMock) {
    if (!allowRecoveryWhenMock) return;
    const recoveryOutcome = runMockFallbackRecovery({
      currentDatabase: db,
      createDatabase: () => new HangaRoaDatabase(),
      attachDatabaseEvents,
    });

    db = recoveryOutcome.database;
    setUsingMock(recoveryOutcome.fallbackMode);

    if (recoveryOutcome.fallbackMode) {
      invalidateVerifiedOpenHealth();
      backgroundRecoveryScheduler.schedule();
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
    const waitAction = await runOpeningWaitFlow({
      isOpening: () => isOpening,
      isDbOpen: () => db.isOpen(),
      isUsingMock: () => isUsingMock,
      inFlightOpenPromise: inFlightOpenPromise ?? undefined,
    });
    if (waitAction === 'fallback') {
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
      const openOutcome = await runFreshOpenAttempt({ database: db });

      db = openOutcome.database;
      setUsingMock(openOutcome.fallbackMode);
      if (isUsingMock) {
        invalidateVerifiedOpenHealth();
        backgroundRecoveryScheduler.schedule();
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

export const isDatabaseInFallbackMode = (): boolean => isUsingMock;

export const subscribeDatabaseFallbackMode = (
  listener: (fallbackMode: boolean) => void
): (() => void) => {
  fallbackModeListeners.add(listener);
  return () => {
    fallbackModeListeners.delete(listener);
  };
};

export const getLocalPersistenceRuntimeSnapshot = (): LocalPersistenceRuntimeSnapshot =>
  buildLocalPersistenceRuntimeSnapshot({
    indexedDbAvailable: isIndexedDBAvailable(),
    isUsingMock,
  });

export { db as hospitalDB };
export { createMockDatabase } from './indexedDbMockFactory';
export { HangaRoaDatabase } from './indexedDbDatabase';
