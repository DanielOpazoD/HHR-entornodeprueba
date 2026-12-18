import { useState } from 'react';
import { useSyncQueueMonitor } from '../hooks/useSyncQueueMonitor';

const PAGE_SIZE = 12;

export function useLocalSyncQueue(enabled: boolean) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  // Request one extra row to decide whether the next page exists.
  const { stats, operations, refresh } = useSyncQueueMonitor({
    enabled,
    operationLimit: enabled ? limit + 1 : 0,
  });
  return {
    stats,
    refresh,
    operations: operations.slice(0, limit),
    pagination: {
      hasMore: operations.length > limit,
      onShowMore: () => setLimit(value => value + PAGE_SIZE),
    },
  };
}
