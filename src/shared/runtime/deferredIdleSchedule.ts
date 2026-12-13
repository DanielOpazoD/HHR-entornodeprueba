export const supportsIdleCallback = (): boolean =>
  typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function';

/** Without idle callbacks, only callers requesting a delay yield to a timer. */
export const scheduleWhenIdle = (
  task: () => void,
  timeoutMs = 400,
  fallbackDelayMs?: number
): (() => void) => {
  if (!supportsIdleCallback()) {
    if (fallbackDelayMs !== undefined && typeof window !== 'undefined') {
      const timer = window.setTimeout(task, fallbackDelayMs);
      return () => window.clearTimeout(timer);
    }
    task();
    return () => undefined;
  }

  let cancelled = false;
  const handle = window.requestIdleCallback(
    () => {
      if (!cancelled) {
        task();
      }
    },
    { timeout: timeoutMs }
  );

  return () => {
    cancelled = true;
    window.cancelIdleCallback?.(handle);
  };
};
