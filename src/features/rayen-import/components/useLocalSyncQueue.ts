import { useState } from 'react';
import { useSyncQueueMonitor } from '../hooks/useSyncQueueMonitor';
import { getLocalSyncStatus } from './localSyncPresentation';

const PAGE_SIZE = 12;

export function useLocalSyncQueue(mode: 'closed' | 'summary' | 'details') {
  const [limit, setLimit] = useState(PAGE_SIZE);
  // Request one extra row to decide whether the next page exists.
  const { stats, operations, refresh } = useSyncQueueMonitor({
    enabled: mode !== 'closed',
    operationLimit: mode === 'details' ? limit + 1 : 0,
  });
  return {
    ...getLocalSyncStatus(stats),
    details: {
      stats,
      refresh,
      operations: operations.slice(0, limit),
      pagination: {
        hasMore: operations.length > limit,
        onShowMore: () => setLimit(value => value + PAGE_SIZE),
      },
    },
  };
}
