/**
 * Runs an async mapper across `items` with bounded concurrency while preserving input order.
 */
export const mapWithConcurrency = async <TInput, TOutput>(
  items: readonly TInput[],
  concurrency: number,
  mapper: (item: TInput, index: number) => Promise<TOutput>
): Promise<TOutput[]> => {
  if (items.length === 0) return [];

  const workers = Math.max(1, Math.min(Math.floor(concurrency), items.length));
  const results = new Array<TOutput>(items.length);
  let nextIndex = 0;

  const runWorker = async () => {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await mapper(items[currentIndex] as TInput, currentIndex);
    }
  };

  await Promise.all(Array.from({ length: workers }, () => runWorker()));
  return results;
};
