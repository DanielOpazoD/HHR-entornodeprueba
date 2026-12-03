type BrowserWindowWithIdleCallback = Window & {
  requestIdleCallback?: (callback: IdleRequestCallback, options?: IdleRequestOptions) => number;
  cancelIdleCallback?: (handle: number) => void;
};

export const supportsIdleCallback = (): boolean =>
  typeof window !== 'undefined' &&
  typeof (window as BrowserWindowWithIdleCallback).requestIdleCallback === 'function';

/**
 * Schedules a low-priority startup task on browser idle (bounded by `timeoutMs`)
 * so secondary work yields to initial census rendering. Falls back synchronously
 * when `requestIdleCallback` is unavailable so non-browser runtimes keep
 * deterministic execution without extra timer ticks.
 */
export const scheduleWhenIdle = (task: () => void, timeoutMs = 400): (() => void) => {
  if (!supportsIdleCallback()) {
    task();
    return () => undefined;
  }

  const browserWindow = window as BrowserWindowWithIdleCallback;
  let cancelled = false;
  const handle = browserWindow.requestIdleCallback!(
    () => {
      if (!cancelled) {
        task();
      }
    },
    { timeout: timeoutMs }
  );

  return () => {
    cancelled = true;
    browserWindow.cancelIdleCallback?.(handle);
  };
};
