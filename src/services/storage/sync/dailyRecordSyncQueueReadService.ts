import { ensureDbReady, hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { holdsDailyRecordProjection } from '@/services/storage/sync/dexieSyncQueueQuarantine';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordQueuedWriteState, SyncTask } from '@/services/storage/syncQueueTypes';

const ACTIVE_WRITE_STATES = new Set<SyncTask['status']>(['PENDING', 'PROCESSING']);
const UNRESOLVED_WRITE_STATES = new Set<SyncTask['status']>([
  'PENDING',
  'PROCESSING',
  'FAILED',
  'CONFLICT',
]);

// A released write still blocks a Rayen checkpoint until its owner retires it,
// but only tasks holding the projection can affect the exact local version.
export const readDailyRecordQueueState = async (
  date: string,
  lastUpdated?: string
): Promise<{ writeState: DailyRecordQueuedWriteState; hasPendingWritesForDate: boolean }> => {
  await ensureDbReady();
  const tasks = await hospitalDB.syncQueue.where('key').equals(`daily:${date}`).toArray();
  const hasPendingWritesForDate = tasks.some(
    task => task.type === 'UPDATE_DAILY_RECORD' && UNRESOLVED_WRITE_STATES.has(task.status)
  );
  const writeState = lastUpdated === undefined ? 'none' : versionState(tasks, date, lastUpdated);
  return { writeState, hasPendingWritesForDate };
};

const versionState = (
  tasks: SyncTask[],
  date: string,
  lastUpdated: string
): DailyRecordQueuedWriteState => {
  const statuses = tasks
    .filter(
      task =>
        holdsDailyRecordProjection(task, date) &&
        (task.payload as Partial<DailyRecord> | null | undefined)?.lastUpdated === lastUpdated
    )
    .map(task => task.status);
  if (statuses.includes('CONFLICT')) return 'conflict';
  if (statuses.includes('FAILED')) return 'failed';
  return statuses.some(status => ACTIVE_WRITE_STATES.has(status)) ? 'active' : 'none';
};
