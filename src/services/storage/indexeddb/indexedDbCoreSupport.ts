export interface IndexedDbErrorDetails {
  errorName: string;
  errorMessage: string;
}

export type IndexedDbOpenWaitOutcome = 'opened' | 'mock' | 'stalled' | 'settled';

export const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

export const runIndexedDbOperationWithTimeout = async <T>(
  operation: () => Promise<T>,
  timeoutMs: number,
  timeoutMessage: string
): Promise<T> => {
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutHandle = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
  });

  try {
    return await Promise.race([operation(), timeoutPromise]);
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
  }
};

export const resolveIndexedDbErrorDetails = (error: unknown): IndexedDbErrorDetails => ({
  errorName: error && typeof error === 'object' && 'name' in error ? String(error.name) : 'Unknown',
  errorMessage:
    error && typeof error === 'object' && 'message' in error
      ? String(error.message)
      : String(error),
});

export const isDatabaseClosedError = (error: unknown): boolean =>
  Boolean(
    error &&
    typeof error === 'object' &&
    (error as { name?: string }).name === 'DatabaseClosedError'
  );

const matchesRecoverableIndexedDbConnectionError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') return false;
  const name = 'name' in error ? String((error as { name?: unknown }).name || '') : '';
  if (name === 'DatabaseClosedError' || name === 'TransactionInactiveError') return true;
  if (name === 'InvalidStateError') {
    const message =
      'message' in error ? String((error as { message?: unknown }).message || '') : '';
    return /closing|closed|database/i.test(message);
  }
  return false;
};

/**
 * True when an IndexedDB call failed because the underlying connection closed or its transaction
 * went inactive (e.g., OS sleep/wake, tab freeze, or cross-tab versionchange within the health TTL).
 * Also inspects Dexie's `.inner` / standard `.cause` wrappers because Dexie wraps transaction aborts.
 */
export const isRecoverableIndexedDbConnectionError = (error: unknown): boolean => {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth += 1) {
    if (matchesRecoverableIndexedDbConnectionError(current)) return true;
    const record = current as { inner?: unknown; cause?: unknown };
    const next = record.inner ?? record.cause;
    if (!next || next === current) break;
    current = next;
  }
  return false;
};

export interface IndexedDbConnectionRecoveryOptions {
  ensureReady: (options?: {
    allowRecoveryWhenMock?: boolean;
    forceHealthCheck?: boolean;
  }) => Promise<void>;
  canRetry?: () => boolean;
}

/**
 * Runs an IndexedDB operation once and, if the underlying connection closed or its transaction went
 * inactive inside the health TTL, forces a health check/reopen and retries exactly once.
 */
export const runWithIndexedDbConnectionRecovery = async <T>(
  operation: (forceHealthCheck: boolean) => Promise<T>,
  options: IndexedDbConnectionRecoveryOptions
): Promise<T> => {
  try {
    await options.ensureReady({});
    return await operation(false);
  } catch (firstError) {
    if (
      !isRecoverableIndexedDbConnectionError(firstError) ||
      (options.canRetry && !options.canRetry())
    ) {
      throw firstError;
    }
    await options.ensureReady({ forceHealthCheck: true, allowRecoveryWhenMock: true });
    return await operation(true);
  }
};

export interface IndexedDbResumeWakeupHandlers {
  isFallbackMode: () => boolean;
  onInvalidateHealth: () => void;
  onForegroundFallbackRecover: () => void;
}

/**
 * Wakes a paused/fallback IndexedDB instance when a clinical workstation returns from sleep,
 * bfcache, or background throttling — zero polling timers while hidden or healthy.
 */
export const attachIndexedDbResumeWakeup = (
  handlers: IndexedDbResumeWakeupHandlers
): (() => void) => {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => undefined;
  }

  const handleVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      if (handlers.isFallbackMode()) {
        handlers.onForegroundFallbackRecover();
      }
    }
  };

  const handlePageShow = (event: PageTransitionEvent) => {
    if (!event.persisted) return;
    handlers.onInvalidateHealth();
    if (handlers.isFallbackMode()) {
      handlers.onForegroundFallbackRecover();
    }
  };

  document.addEventListener('visibilitychange', handleVisibilityChange);
  window.addEventListener('pageshow', handlePageShow);

  return () => {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    window.removeEventListener('pageshow', handlePageShow);
  };
};

export interface LocalPersistenceRuntimeSnapshot {
  indexedDbAvailable: boolean;
  fallbackMode: boolean;
  runtimeState: 'ok' | 'recoverable';
}

let databaseFallbackMode = false;
const databaseFallbackModeListeners = new Set<(fallbackMode: boolean) => void>();

export const isDatabaseInFallbackMode = (): boolean => databaseFallbackMode;

export const setDatabaseFallbackMode = (nextValue: boolean): void => {
  if (databaseFallbackMode === nextValue) {
    return;
  }
  databaseFallbackMode = nextValue;
  databaseFallbackModeListeners.forEach(listener => {
    try {
      listener(databaseFallbackMode);
    } catch {
      // Ignore subscriber errors so persistence recovery keeps running.
    }
  });
};

export const subscribeDatabaseFallbackMode = (
  listener: (fallbackMode: boolean) => void
): (() => void) => {
  databaseFallbackModeListeners.add(listener);
  return () => {
    databaseFallbackModeListeners.delete(listener);
  };
};

export const shouldExposeDatabaseFallbackToUi = ({
  fallbackMode,
  localOverrideActive,
}: {
  fallbackMode: boolean;
  localOverrideActive: boolean;
}): boolean => fallbackMode && !localOverrideActive;

export const buildLocalPersistenceRuntimeSnapshot = ({
  indexedDbAvailable,
  isUsingMock,
}: {
  indexedDbAvailable: boolean;
  isUsingMock: boolean;
}): LocalPersistenceRuntimeSnapshot => ({
  indexedDbAvailable,
  fallbackMode: isUsingMock,
  runtimeState: isUsingMock ? 'recoverable' : 'ok',
});

export const resolveIndexedDbRecoveryDelay = (
  attempt: number,
  retryDelays: readonly number[]
): number => retryDelays[Math.min(Math.max(attempt - 1, 0), retryDelays.length - 1)] ?? 0;

export const openIndexedDbWithRetries = async ({
  open,
  retryDelays,
  wait = sleep,
}: {
  open: () => Promise<unknown>;
  retryDelays: readonly number[];
  wait?: (ms: number) => Promise<void>;
}): Promise<void> => {
  let openError: unknown = undefined;

  for (const retryDelay of retryDelays) {
    try {
      await open();
      return;
    } catch (attemptError) {
      openError = attemptError;
      await wait(retryDelay);
    }
  }

  throw openError || new Error('IndexedDB open failed');
};

export const waitForIndexedDbOpenResolution = async ({
  isOpening,
  isDbOpen,
  isUsingMock,
  inFlightOpenPromise,
  maxAttempts = 50,
  pollIntervalMs = 100,
  wait = sleep,
}: {
  isOpening: () => boolean;
  isDbOpen: () => boolean;
  isUsingMock: () => boolean;
  inFlightOpenPromise?: Promise<unknown>;
  maxAttempts?: number;
  pollIntervalMs?: number;
  wait?: (ms: number) => Promise<void>;
}): Promise<IndexedDbOpenWaitOutcome> => {
  const resolveCurrentOutcome = (): IndexedDbOpenWaitOutcome => {
    if (isOpening()) {
      return 'stalled';
    }
    if (isDbOpen()) {
      return 'opened';
    }
    if (isUsingMock()) {
      return 'mock';
    }
    return 'settled';
  };

  if (inFlightOpenPromise && isOpening()) {
    const stallTimeoutMs = Math.max(1, maxAttempts * pollIntervalMs);
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const stallPromise = new Promise<'timeout'>(resolve => {
      timeoutHandle = setTimeout(() => resolve('timeout'), stallTimeoutMs);
    });
    try {
      await Promise.race([
        inFlightOpenPromise.then(
          () => 'done',
          () => 'done'
        ),
        stallPromise,
      ]);
    } finally {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
      }
    }
    return resolveCurrentOutcome();
  }

  let attempts = 0;

  while (isOpening() && attempts < maxAttempts) {
    await wait(pollIntervalMs);
    attempts++;

    if (isDbOpen()) {
      return 'opened';
    }
    if (isUsingMock()) {
      return 'mock';
    }
  }

  return resolveCurrentOutcome();
};

export type IndexedDbOpenHealth = 'unopened' | 'ready' | 'closed';

interface IndexedDbHealthDatabase {
  isOpen: () => boolean;
  settings: {
    get: (key: string) => Promise<unknown>;
  };
}

export const resolveIndexedDbOpenHealth = async (
  database: IndexedDbHealthDatabase
): Promise<IndexedDbOpenHealth> => {
  if (!database.isOpen()) {
    return 'unopened';
  }

  try {
    await database.settings.get('__health_check__');
    return 'ready';
  } catch (error: unknown) {
    return isDatabaseClosedError(error) ? 'closed' : 'ready';
  }
};
