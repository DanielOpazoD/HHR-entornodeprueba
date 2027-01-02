import type { OperationalTelemetryOperation } from '@/shared/observability/operationalTelemetryOperations';
import type { OperationalRuntimeState } from '@/shared/observability/operationalRuntimeState';
import { extractOperationalErrorName } from '@/services/observability/operationalError';
import { recordOperationalTelemetry } from '@/services/observability/operationalTelemetryRecorder';
import type { IndexedDbDatabaseLike, IndexedDbTableMap } from './indexedDbContracts';
import { resolveIndexedDbErrorDetails } from './indexedDbCoreSupport';
import { createMockDatabase } from './indexedDbMockFactory';

export const INDEXED_DB_OPEN_TIMEOUT_MS = 12_000;
export const INDEXED_DB_RECOVERY_RETRY_DELAYS_MS = [500, 1_500, 4_000, 8_000] as const;
export const MAX_BACKGROUND_RECOVERY_ATTEMPTS = 6;

export interface IndexedDbRecoveryBudgetSnapshot {
  openTimeoutMs: number;
  retryDelaysMs: readonly number[];
  maxBackgroundRecoveryAttempts: number;
}

export const getIndexedDbRecoveryBudgetSnapshot = (): IndexedDbRecoveryBudgetSnapshot => ({
  openTimeoutMs: INDEXED_DB_OPEN_TIMEOUT_MS,
  retryDelaysMs: INDEXED_DB_RECOVERY_RETRY_DELAYS_MS,
  maxBackgroundRecoveryAttempts: MAX_BACKGROUND_RECOVERY_ATTEMPTS,
});

export const recordIndexedDbRecoveryFailure = (
  error: unknown,
  options: {
    runtimeState?: OperationalRuntimeState;
    context?: Record<string, unknown>;
  } = {}
): void => {
  const errorName = extractOperationalErrorName(error);
  const context =
    errorName && !(options.context && 'errorName' in options.context)
      ? { errorName, ...options.context }
      : options.context;

  recordOperationalTelemetry({
    category: 'indexeddb',
    status: 'failed',
    runtimeState: options.runtimeState || 'blocked',
    operation: 'indexeddb_recovery',
    issues: [error instanceof Error ? error.message : 'Recovery failed'],
    context,
  });
};

export const recordIndexedDbFallbackMode = (
  errorName: string,
  errorMessage: string,
  context?: Record<string, unknown>
): void => {
  recordOperationalTelemetry({
    category: 'indexeddb',
    status: 'degraded',
    runtimeState: 'recoverable',
    operation: 'indexeddb_fallback_mode',
    issues: [errorMessage || 'IndexedDB fallback activated'],
    context: { errorName, ...context },
  });
};

export const recordIndexedDbRecoveryNotice = (
  operation: OperationalTelemetryOperation,
  issue: string,
  context?: Record<string, unknown>,
  runtimeState: OperationalRuntimeState = 'degraded'
): void => {
  recordOperationalTelemetry({
    category: 'indexeddb',
    status: runtimeState === 'blocked' ? 'failed' : 'degraded',
    runtimeState,
    operation,
    issues: [issue],
    context,
  });
};

type IndexedDbEventSource = {
  on: (event: 'blocked' | 'close', callback: () => void) => void;
};

export const attachIndexedDbWarningBindings = (
  database: IndexedDbEventSource,
  isUsingMock: () => boolean,
  emittedWarnings: Set<string>,
  recordNotice: typeof recordIndexedDbRecoveryNotice = recordIndexedDbRecoveryNotice
): void => {
  database.on('blocked', () => {
    if (emittedWarnings.has('blocked')) return;
    emittedWarnings.add('blocked');
    recordNotice('indexeddb_blocked', 'La base IndexedDB fue bloqueada por otra pestana.');
  });

  database.on('close', () => {
    if (isUsingMock() || emittedWarnings.has('unexpected-close')) return;
    emittedWarnings.add('unexpected-close');
    recordNotice(
      'indexeddb_unexpected_close',
      'La conexion de IndexedDB se cerro de forma inesperada.'
    );
  });
};

const CONSTRUCT_FAILED_FALLBACK_MESSAGE =
  'IndexedDB no pudo inicializarse y se activo el modo fallback local.';

export interface IndexedDbDatabaseCreationOutcome<TDatabase> {
  database: TDatabase;
  fallbackMode: boolean;
}

export interface CreateIndexedDbDatabaseOrFallbackOptions<
  TDatabase extends IndexedDbTableMap,
  TFallback extends IndexedDbTableMap = IndexedDbDatabaseLike,
> {
  createDatabase: () => TDatabase;
  createMockDatabase: () => TFallback;
  attachDatabaseEvents: (database: TDatabase) => void;
  recordRecoveryFailure?: typeof recordIndexedDbRecoveryFailure;
  recordFallbackMode?: typeof recordIndexedDbFallbackMode;
  getBudgetSnapshot?: () => object;
}

export const assignIndexedDbMockTables = <TDatabase extends IndexedDbTableMap>(
  database: TDatabase,
  mock: IndexedDbTableMap
): TDatabase => {
  database.dailyRecords = mock.dailyRecords;
  database.catalogs = mock.catalogs;
  database.errorLogs = mock.errorLogs;
  database.auditLogs = mock.auditLogs;
  database.settings = mock.settings;
  database.syncQueue = mock.syncQueue;

  return database;
};

export const createIndexedDbDatabaseOrFallback = <
  TDatabase extends IndexedDbTableMap,
  TFallback extends IndexedDbTableMap = IndexedDbDatabaseLike,
>({
  createDatabase,
  createMockDatabase: buildMockDatabase,
  attachDatabaseEvents,
  recordRecoveryFailure = recordIndexedDbRecoveryFailure,
  recordFallbackMode = recordIndexedDbFallbackMode,
  getBudgetSnapshot = getIndexedDbRecoveryBudgetSnapshot,
}: CreateIndexedDbDatabaseOrFallbackOptions<
  TDatabase,
  TFallback
>): IndexedDbDatabaseCreationOutcome<TDatabase | TFallback> => {
  try {
    const database = createDatabase();
    attachDatabaseEvents(database);

    return {
      database,
      fallbackMode: false,
    };
  } catch (error) {
    recordRecoveryFailure(error);
    recordFallbackMode('construct_failed', CONSTRUCT_FAILED_FALLBACK_MESSAGE, {
      ...getBudgetSnapshot(),
    });

    return {
      database: buildMockDatabase(),
      fallbackMode: true,
    };
  }
};

export interface IndexedDbInitialOpenRecoveryOutcome<TDatabase> {
  database: TDatabase;
  fallbackMode: boolean;
}

export interface IndexedDbInitialOpenRecoveryOptions<TDatabase> {
  error: unknown;
  activateMockFallback: () => TDatabase;
  getBudgetSnapshot?: () => object;
  recordRecoveryNotice?: typeof recordIndexedDbRecoveryNotice;
  recordFallbackMode?: typeof recordIndexedDbFallbackMode;
}

/**
 * When HangaRoaDB cannot be opened, the app keeps working on in-memory tables and retries the real
 * database in the background. It never deletes it on its own: the database holds the sync queue
 * and the local records, and the usual causes (a VersionError after a newer app version upgraded
 * it, a transient UnknownError) leave that data readable later. Only the explicit reset offered by
 * the storage status badge deletes it.
 */
export const recoverIndexedDbInitialOpenFailure = async <TDatabase>({
  error,
  activateMockFallback,
  getBudgetSnapshot = getIndexedDbRecoveryBudgetSnapshot,
  recordRecoveryNotice = recordIndexedDbRecoveryNotice,
  recordFallbackMode = recordIndexedDbFallbackMode,
}: IndexedDbInitialOpenRecoveryOptions<TDatabase>): Promise<
  IndexedDbInitialOpenRecoveryOutcome<TDatabase>
> => {
  const { errorName, errorMessage } = resolveIndexedDbErrorDetails(error);
  const budgetSnapshot: Record<string, unknown> = { ...getBudgetSnapshot() };

  recordRecoveryNotice(
    'indexeddb_initial_open_failed',
    'La apertura inicial de IndexedDB fallo; la app sigue en memoria y reintentara sin borrar la base local.',
    {
      errorName,
      errorMessage,
      ...budgetSnapshot,
    }
  );
  recordFallbackMode(errorName, errorMessage || 'IndexedDB fallback activated', budgetSnapshot);

  return {
    database: activateMockFallback(),
    fallbackMode: true,
  };
};

interface RestoreIndexedDbFromMockFallbackOptions<Database extends IndexedDbDatabaseLike> {
  currentDatabase: Database;
  createDatabase: () => Database;
  attachDatabaseEvents: (database: Database) => void;
  recordRecoveryFailure: (error: unknown) => void;
}

export const restoreIndexedDbFromMockFallback = <Database extends IndexedDbDatabaseLike>({
  currentDatabase,
  createDatabase,
  attachDatabaseEvents,
  recordRecoveryFailure,
}: RestoreIndexedDbFromMockFallbackOptions<Database>): IndexedDbDatabaseCreationOutcome<Database> => {
  try {
    const database = createDatabase();
    attachDatabaseEvents(database);

    return {
      database,
      fallbackMode: false,
    };
  } catch (error) {
    recordRecoveryFailure(error);

    return {
      database: currentDatabase,
      fallbackMode: true,
    };
  }
};

interface RecoverIndexedDbInitialOpenRuntimeFailureOptions {
  error: unknown;
  database: IndexedDbDatabaseLike;
  activateMockFallback?: () => IndexedDbDatabaseLike;
}

export const recoverIndexedDbInitialOpenRuntimeFailure = async ({
  error,
  database,
  activateMockFallback = () => {
    const mock = createMockDatabase();
    // Switch the entire database surface (tables + transaction/lifecycle methods) to the
    // in-memory fallback so callers using either the returned instance or a cached reference
    // never invoke Dexie's real `transaction()` on a database that failed to open.
    assignIndexedDbMockTables(database, mock);
    database.transaction = mock.transaction;
    database.isOpen = mock.isOpen;
    database.open = mock.open;
    database.close = mock.close;
    database.delete = mock.delete;
    database.on = mock.on;
    return mock;
  },
}: RecoverIndexedDbInitialOpenRuntimeFailureOptions) =>
  recoverIndexedDbInitialOpenFailure({ error, activateMockFallback });
