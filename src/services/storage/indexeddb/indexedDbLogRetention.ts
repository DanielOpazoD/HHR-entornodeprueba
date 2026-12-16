import { hospitalDB } from './indexedDbCore';

// Count and remove within one snapshot so two tabs cannot prune the same excess twice.
export const pruneExcessLogs = (
  table: typeof hospitalDB.auditLogs | typeof hospitalDB.errorLogs,
  limit: number
) =>
  hospitalDB.transaction('rw', table, async () => {
    const excess = (await table.count()) - limit;
    if (excess <= 0) return 0;
    const keys = (await table.orderBy('timestamp').limit(excess).primaryKeys()) as string[];
    if (keys.length) await table.bulkDelete(keys);
    return keys.length;
  });
