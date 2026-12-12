import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { matchesOwner } from '@/services/storage/sync/dexieSyncQueueQuarantine';

// Tests inspect every persisted task, including retained backups hidden from the live queue.
export const readOwnedSyncTasks = async (ownerKey: string | null) =>
  (await hospitalDB.syncQueue.toArray()).filter(task => matchesOwner(ownerKey, task.ownerKey));
