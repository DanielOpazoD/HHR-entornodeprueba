type QueryCacheClearer = () => void;

let registeredQueryCacheClearer: QueryCacheClearer | null = null;

/**
 * Registers the active React Query cache clearer when queryClient is loaded.
 */
export const registerQueryCacheClearer = (clearer: QueryCacheClearer): void => {
  registeredQueryCacheClearer = clearer;
};

/**
 * Clears all queries and mutations from the active query cache synchronously.
 * Must be called on logout or owner switch to prevent clinical data leakage
 * between sessions. Before the authenticated shell loads queryClient, no query
 * cache exists yet so this stays a synchronous no-op.
 */
export const clearQueryCache = (): void => {
  registeredQueryCacheClearer?.();
};
