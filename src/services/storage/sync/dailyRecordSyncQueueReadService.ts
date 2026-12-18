import { isRayenAuditConflict } from './dailyRecordBaseReview';
import { isAdmittedOwner } from '@/services/session/authoringSession';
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
): Promise<{
  writeState: DailyRecordQueuedWriteState;
  hasPendingWritesForDate: boolean;
  pendingRayenHistory?: DailyRecord['rayenSyncHistory'];
}> => {
  await ensureDbReady();
  const tasks = await hospitalDB.syncQueue.where('key').equals(`daily:${date}`).toArray();
  const unresolved = tasks.filter(
    task => task.type === 'UPDATE_DAILY_RECORD' && UNRESOLVED_WRITE_STATES.has(task.status)
  );
  const writeState = lastUpdated === undefined ? 'none' : versionState(tasks, date, lastUpdated);
  const state = { writeState, hasPendingWritesForDate: unresolved.length > 0 };
  // Older versions could quarantine the audit alone. Never replay the day or a mixed edit.
  const [task] = unresolved;
  const record = task?.payload as Partial<DailyRecord> | undefined;
  if (
    writeState === 'conflict' &&
    unresolved.length === 1 &&
    task?.ownerKey &&
    isAdmittedOwner(task.ownerKey) &&
    isRayenAuditConflict(task) &&
    record?.date === date &&
    Array.isArray(record.rayenSyncHistory)
  )
    return { ...state, pendingRayenHistory: record.rayenSyncHistory };
  return state;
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
