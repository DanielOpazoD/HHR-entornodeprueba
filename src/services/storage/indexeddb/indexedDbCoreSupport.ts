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
