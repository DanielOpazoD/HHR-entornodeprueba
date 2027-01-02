import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { getLocalPersistenceRuntimeSnapshot } from '@/services/storage/indexeddb/indexedDbCore';
import {
  attachIndexedDbResumeWakeup,
  buildLocalPersistenceRuntimeSnapshot,
  isDatabaseClosedError,
  isRecoverableIndexedDbConnectionError,
  openIndexedDbWithRetries,
  resolveIndexedDbErrorDetails,
  resolveIndexedDbOpenHealth,
  resolveIndexedDbRecoveryDelay,
  runIndexedDbOperationWithTimeout,
  runWithIndexedDbConnectionRecovery,
  shouldExposeDatabaseFallbackToUi,
  waitForIndexedDbOpenResolution,
} from '@/services/storage/indexeddb/indexedDbCoreSupport';

describe('indexedDbCoreSupport', () => {
  it('extracts stable error details from arbitrary values', () => {
    expect(resolveIndexedDbErrorDetails(new Error('boom'))).toEqual({
      errorName: 'Error',
      errorMessage: 'boom',
    });
    expect(resolveIndexedDbErrorDetails('plain failure')).toEqual({
      errorName: 'Unknown',
      errorMessage: 'plain failure',
    });
  });

  it('detects database-closed failures only for the expected error name', () => {
    expect(isDatabaseClosedError({ name: 'DatabaseClosedError' })).toBe(true);
    expect(isDatabaseClosedError({ name: 'AbortError' })).toBe(false);
    expect(isDatabaseClosedError(null)).toBe(false);
  });

  it('detects recoverable IndexedDB connection errors without catching quota or unrelated state errors', () => {
    expect(isRecoverableIndexedDbConnectionError({ name: 'DatabaseClosedError' })).toBe(true);
    expect(isRecoverableIndexedDbConnectionError({ name: 'TransactionInactiveError' })).toBe(true);
    expect(
      isRecoverableIndexedDbConnectionError({
        name: 'InvalidStateError',
        message: 'The database connection is closing.',
      })
    ).toBe(true);
    expect(
      isRecoverableIndexedDbConnectionError({
        name: 'AbortError',
        inner: {
          name: 'InvalidStateError',
          message: 'The database connection is closing.',
        },
      })
    ).toBe(true);
    expect(
      isRecoverableIndexedDbConnectionError({
        name: 'InvalidStateError',
        message: 'Cursor already iterated',
      })
    ).toBe(false);
    expect(
      isRecoverableIndexedDbConnectionError({
        name: 'QuotaExceededError',
        message: 'Disk full',
      })
    ).toBe(false);
    expect(isRecoverableIndexedDbConnectionError(null)).toBe(false);
  });

  it('clamps recovery delays to the configured retry window', () => {
    expect(resolveIndexedDbRecoveryDelay(1, [10, 20, 30])).toBe(10);
    expect(resolveIndexedDbRecoveryDelay(2, [10, 20, 30])).toBe(20);
    expect(resolveIndexedDbRecoveryDelay(99, [10, 20, 30])).toBe(30);
  });

  it('wraps IndexedDB operations with a timeout boundary', async () => {
    await expect(
      runIndexedDbOperationWithTimeout(() => Promise.resolve('ready'), 1000, 'timed out')
    ).resolves.toBe('ready');

    vi.useFakeTimers();
    const timedOut = runIndexedDbOperationWithTimeout(
      () => new Promise(() => undefined),
      10,
      'indexeddb stalled'
    );
    const timeoutExpectation = expect(timedOut).rejects.toThrow('indexeddb stalled');

    await vi.advanceTimersByTimeAsync(10);
    await timeoutExpectation;
    vi.useRealTimers();
  });

  it('opens with retry delays and rethrows the last failure', async () => {
    const wait = vi.fn().mockResolvedValue(undefined);
    const open = vi.fn().mockRejectedValueOnce(new Error('first')).mockResolvedValueOnce(undefined);

    await expect(openIndexedDbWithRetries({ open, retryDelays: [10, 20], wait })).resolves.toBe(
      undefined
    );
    expect(open).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledWith(10);

    const failingOpen = vi.fn().mockRejectedValue(new Error('last'));
    await expect(
      openIndexedDbWithRetries({ open: failingOpen, retryDelays: [10, 20], wait })
    ).rejects.toThrow('last');
  });

  it('waits for concurrent opens to settle into opened, mock, stalled or settled states', async () => {
    const wait = vi.fn().mockResolvedValue(undefined);

    let opening = true;
    let open = false;
    let mock = false;
    const opened = waitForIndexedDbOpenResolution({
      isOpening: () => opening,
      isDbOpen: () => open,
      isUsingMock: () => mock,
      maxAttempts: 3,
      pollIntervalMs: 1,
      wait: async () => {
        await wait();
        opening = false;
        open = true;
      },
    });
    await expect(opened).resolves.toBe('opened');

    opening = true;
    open = false;
    mock = false;
    const mocked = waitForIndexedDbOpenResolution({
      isOpening: () => opening,
      isDbOpen: () => open,
      isUsingMock: () => mock,
      maxAttempts: 3,
      pollIntervalMs: 1,
      wait: async () => {
        opening = false;
        mock = true;
      },
    });
    await expect(mocked).resolves.toBe('mock');

    await expect(
      waitForIndexedDbOpenResolution({
        isOpening: () => true,
        isDbOpen: () => false,
        isUsingMock: () => false,
        maxAttempts: 2,
        pollIntervalMs: 1,
        wait,
      })
    ).resolves.toBe('stalled');

    await expect(
      waitForIndexedDbOpenResolution({
        isOpening: () => false,
        isDbOpen: () => false,
        isUsingMock: () => false,
      })
    ).resolves.toBe('settled');
  });

  it('resolves immediately via inFlightOpenPromise without polling intervals', async () => {
    const wait = vi.fn().mockResolvedValue(undefined);
    let opening = true;
    let open = false;
    const inFlight = Promise.withResolvers<void>();

    const resolution = waitForIndexedDbOpenResolution({
      isOpening: () => opening,
      isDbOpen: () => open,
      isUsingMock: () => false,
      inFlightOpenPromise: inFlight.promise,
      maxAttempts: 50,
      pollIntervalMs: 100,
      wait,
    });

    opening = false;
    open = true;
    inFlight.resolve();

    await expect(resolution).resolves.toBe('opened');
    expect(wait).not.toHaveBeenCalled();

    vi.useFakeTimers();
    const stalled = waitForIndexedDbOpenResolution({
      isOpening: () => true,
      isDbOpen: () => false,
      isUsingMock: () => false,
      inFlightOpenPromise: new Promise(() => undefined),
      maxAttempts: 2,
      pollIntervalMs: 10,
      wait,
    });
    await vi.advanceTimersByTimeAsync(20);
    await expect(stalled).resolves.toBe('stalled');
    vi.useRealTimers();
  });

  it('resolves open health across unopened, ready, closed, and non-closed errors', async () => {
    const unopened = { isOpen: vi.fn(() => false), settings: { get: vi.fn() } };
    await expect(resolveIndexedDbOpenHealth(unopened)).resolves.toBe('unopened');
    expect(unopened.settings.get).not.toHaveBeenCalled();

    const ready = {
      isOpen: vi.fn(() => true),
      settings: { get: vi.fn(() => Promise.resolve(null)) },
    };
    await expect(resolveIndexedDbOpenHealth(ready)).resolves.toBe('ready');
    expect(ready.settings.get).toHaveBeenCalledWith('__health_check__');

    const closed = {
      isOpen: vi.fn(() => true),
      settings: { get: vi.fn(() => Promise.reject({ name: 'DatabaseClosedError' })) },
    };
    await expect(resolveIndexedDbOpenHealth(closed)).resolves.toBe('closed');

    const quota = {
      isOpen: vi.fn(() => true),
      settings: { get: vi.fn(() => Promise.reject({ name: 'QuotaExceededError' })) },
    };
    await expect(resolveIndexedDbOpenHealth(quota)).resolves.toBe('ready');
  });

  it('retries exactly once via forceHealthCheck on recoverable connection errors and respects canRetry', async () => {
    const ensureReady = vi.fn().mockResolvedValue(undefined);
    let attempts = 0;
    const value = await runWithIndexedDbConnectionRecovery(
      async () => {
        attempts += 1;
        if (attempts === 1) {
          throw Object.assign(new Error('closed'), { name: 'DatabaseClosedError' });
        }
        return 'ok';
      },
      { ensureReady }
    );
    expect(value).toBe('ok');
    expect(ensureReady).toHaveBeenNthCalledWith(1, {});
    expect(ensureReady).toHaveBeenNthCalledWith(2, {
      forceHealthCheck: true,
      allowRecoveryWhenMock: true,
    });

    ensureReady.mockClear();
    await expect(
      runWithIndexedDbConnectionRecovery(
        async () => {
          throw Object.assign(new Error('closed'), { name: 'DatabaseClosedError' });
        },
        { ensureReady, canRetry: () => false }
      )
    ).rejects.toThrow('closed');
    expect(ensureReady).toHaveBeenCalledTimes(1);

    ensureReady.mockClear();
    await expect(
      runWithIndexedDbConnectionRecovery(
        async () => {
          throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
        },
        { ensureReady }
      )
    ).rejects.toThrow('full');
    expect(ensureReady).toHaveBeenCalledTimes(1);
  });

  it('wakes fallback IndexedDB on foreground visibility and bfcache pageshow without polling', () => {
    const listeners = new Map<string, Set<EventListener>>();
    const makeTarget = () => ({
      addEventListener: (type: string, fn: EventListener) => {
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        listeners.get(type)?.delete(fn);
      },
    });
    const fakeDoc = { ...makeTarget(), visibilityState: 'hidden' };
    const fakeWin = makeTarget();
    const origDoc = globalThis.document;
    const origWin = globalThis.window;
    Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true });
    Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true });

    let fallback = false;
    const onInvalidateHealth = vi.fn();
    const onForegroundFallbackRecover = vi.fn();

    try {
      const detach = attachIndexedDbResumeWakeup({
        isFallbackMode: () => fallback,
        onInvalidateHealth,
        onForegroundFallbackRecover,
      });

      fakeDoc.visibilityState = 'visible';
      listeners.get('visibilitychange')?.forEach(fn => fn(new Event('visibilitychange')));
      expect(onForegroundFallbackRecover).not.toHaveBeenCalled();

      fallback = true;
      listeners.get('visibilitychange')?.forEach(fn => fn(new Event('visibilitychange')));
      expect(onForegroundFallbackRecover).toHaveBeenCalledTimes(1);

      listeners.get('pageshow')?.forEach(fn => fn({ persisted: false } as PageTransitionEvent));
      expect(onInvalidateHealth).not.toHaveBeenCalled();

      listeners.get('pageshow')?.forEach(fn => fn({ persisted: true } as PageTransitionEvent));
      expect(onInvalidateHealth).toHaveBeenCalledTimes(1);
      expect(onForegroundFallbackRecover).toHaveBeenCalledTimes(2);

      detach();
      listeners.get('visibilitychange')?.forEach(fn => fn(new Event('visibilitychange')));
      expect(onForegroundFallbackRecover).toHaveBeenCalledTimes(2);
    } finally {
      Object.defineProperty(globalThis, 'document', { value: origDoc, configurable: true });
      Object.defineProperty(globalThis, 'window', { value: origWin, configurable: true });
    }
  });
});

describe('indexedDbRuntimeModeController', () => {
  it('hides only intentional local override fallback from recovery UI', () => {
    expect(
      shouldExposeDatabaseFallbackToUi({ fallbackMode: true, localOverrideActive: false })
    ).toBe(true);
    expect(
      shouldExposeDatabaseFallbackToUi({ fallbackMode: true, localOverrideActive: true })
    ).toBe(false);
    expect(
      shouldExposeDatabaseFallbackToUi({ fallbackMode: false, localOverrideActive: true })
    ).toBe(false);
  });

  it('builds the local persistence snapshot without coupling callers to core state', () => {
    expect(
      buildLocalPersistenceRuntimeSnapshot({
        indexedDbAvailable: true,
        isUsingMock: true,
      })
    ).toEqual({
      indexedDbAvailable: true,
      fallbackMode: true,
      runtimeState: 'recoverable',
    });
  });
});

describe('localPersistenceRuntimeSnapshot contract', () => {
  it('exposes the snapshot through the canonical storage/core entrypoint', () => {
    const snapshot = getLocalPersistenceRuntimeSnapshot();

    expect(snapshot).toEqual(
      expect.objectContaining({
        indexedDbAvailable: expect.any(Boolean),
        fallbackMode: expect.any(Boolean),
      })
    );
    expect(snapshot.runtimeState).toBe(snapshot.fallbackMode ? 'recoverable' : 'ok');
  });
});
