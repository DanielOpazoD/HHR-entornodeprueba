/**
 * Runs asynchronous operations with a small FIFO concurrency limit.
 *
 * Unlike fixed-size batches, a new operation starts as soon as an active slot is released. This
 * prevents a slow patient write from delaying unrelated Eloisa reads while preserving explicit
 * backpressure on PDF parsing and extension traffic.
 */
export const createConcurrencyGate = (limit: number, signal?: AbortSignal) => {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error('Concurrency limit must be a positive integer.');
  }

  let active = 0;
  const waiting: Array<() => void> = [];

  const acquire = async (): Promise<void> => {
    if (active < limit) {
      active += 1;
      return;
    }
    await new Promise<void>(resolve => waiting.push(resolve));
  };

  const release = (): void => {
    const next = waiting.shift();
    if (next) {
      next();
      return;
    }
    active -= 1;
  };

  return async <T>(operation: () => Promise<T>): Promise<T> => {
    await acquire();
    try {
      // Work queued behind the gate must not start once the stage was called off.
      if (signal?.aborted) throw signal.reason ?? new Error('Concurrency gate closed by timeout');
      return await operation();
    } finally {
      release();
    }
  };
};

/** Preserve input order while independent official reports finish out of order. */
export const mapWithConcurrency = <T, R>(
  values: readonly T[],
  limit: number,
  worker: (value: T) => Promise<R>
): Promise<R[]> => {
  const run = createConcurrencyGate(limit);
  return Promise.all(values.map(value => run(() => worker(value))));
};
