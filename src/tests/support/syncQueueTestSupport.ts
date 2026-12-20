import { authoredOptions, type PublicWriteOptions } from '@/services/session/authoringSession';
import { ensureDbReady } from '@/services/storage/indexeddb/indexedDbCore';
import { runWithIndexedDbConnectionRecovery } from '@/services/storage/indexeddb/indexedDbCoreSupport';
import { processSyncQueue, type SyncQueueEnqueueResult } from '@/services/storage/sync';
import { createBrowserSyncRuntime } from '@/services/storage/sync/browserSyncRuntime';
import { createDexieSyncQueueStore } from '@/services/storage/sync/dexieSyncQueueStore';
import { enqueueStandaloneSyncTask } from '@/services/storage/sync/enqueueStandaloneSyncTask';
import type { SyncQueueEnqueueOptions } from '@/services/storage/sync/syncQueueEnqueuePolicy';
import { SYNC_QUEUE_MAX_PENDING_TASKS } from '@/services/storage/sync/syncQueueOperationalBudgets';
import type { SyncTask } from '@/services/storage/syncQueueTypes';

type TaskMeta = Pick<SyncTask, 'contexts' | 'origin' | 'recoveryPolicy' | 'syncContract'>;

const syncQueueStore = createDexieSyncQueueStore();
const syncRuntime = createBrowserSyncRuntime();

/**
 * Test-only helper for seeding standalone outbox tasks without writing a local DailyRecord.
 * Production code must use the explicit transactional outbox contracts in `@/services/storage/sync`.
 */
export const queueSyncTask = async (
  type: SyncTask['type'],
  payload: unknown,
  meta?: TaskMeta,
  options: PublicWriteOptions<SyncQueueEnqueueOptions> = {}
): Promise<SyncQueueEnqueueResult> => {
  const authored = authoredOptions(options);
  return runWithIndexedDbConnectionRecovery(
    () =>
      enqueueStandaloneSyncTask(
        {
          store: syncQueueStore,
          runtime: syncRuntime,
          maxPendingTasks: SYNC_QUEUE_MAX_PENDING_TASKS,
          triggerProcessing: () => {
            if (syncRuntime.isOnline()) void processSyncQueue();
          },
        },
        type,
        payload,
        meta,
        authored
      ),
    { ensureReady: ensureDbReady }
  );
};
