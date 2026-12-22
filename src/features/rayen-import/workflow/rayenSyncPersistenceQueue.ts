import {
  guardAuthoringSession,
  type AuthoringSessionGuard,
} from '@/services/session/authoringSession';

export interface RayenSyncPersistenceQueue {
  run<T>(operation: () => Promise<T>): Promise<T>;
  /**
   * `run` with the session captured now, before the wait for its turn: the operation acts for
   * whoever asked for it, never for the person who signed in while it was queued.
   */
  runAuthored<T>(operation: (author: AuthoringSessionGuard) => Promise<T>): Promise<T>;
}

/**
 * Serializes census and audit persistence for the active browser session.
 * A rejected write does not poison the tail, so the next correlated execution can still proceed.
 */
export const createRayenSyncPersistenceQueue = (): RayenSyncPersistenceQueue => {
  let tail: Promise<void> = Promise.resolve();
  const run = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = tail.then(operation);
    tail = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  };

  return {
    run,
    runAuthored: operation => {
      const author = guardAuthoringSession();
      return run(() => operation(author));
    },
  };
};
