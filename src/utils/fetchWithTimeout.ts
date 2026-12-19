export interface TimedAbortSignal {
  signal: AbortSignal;
  didTimeout: () => boolean;
  cleanup: () => void;
}

/**
 * Creates an `AbortSignal` that aborts after `timeoutMs` or when `externalSignal` aborts.
 * Always invoke `cleanup()` in a `finally` block so the timer and listener are released.
 */
export const createTimedAbortSignal = (
  timeoutMs: number,
  externalSignal?: AbortSignal | null,
  timeoutReason?: unknown
): TimedAbortSignal => {
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort(externalSignal?.reason);

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timeoutId = setTimeout(() => {
    timedOut = true;
    if (timeoutReason !== undefined) {
      controller.abort(timeoutReason);
    } else {
      controller.abort();
    }
  }, timeoutMs);

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timeoutId);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
};

export interface FetchWithTimeoutOptions extends RequestInit {
  timeoutMs: number;
  timeoutMessage?: string;
}

/**
 * Wraps `fetch` with a bounded `AbortController` timeout and optional external `AbortSignal`
 * forwarding. Clears the timeout timer in all exit paths.
 */
export const fetchWithTimeout = async (
  input: RequestInfo | URL,
  { timeoutMs, timeoutMessage, signal: externalSignal, ...init }: FetchWithTimeoutOptions
): Promise<Response> => {
  if (typeof AbortController === 'undefined') {
    return fetch(input, { ...init, ...(externalSignal ? { signal: externalSignal } : {}) });
  }

  const timed = createTimedAbortSignal(timeoutMs, externalSignal);

  try {
    return await fetch(input, { ...init, signal: timed.signal });
  } catch (error) {
    if (timed.didTimeout() && timeoutMessage) {
      throw new Error(timeoutMessage);
    }
    throw error;
  } finally {
    timed.cleanup();
  }
};
