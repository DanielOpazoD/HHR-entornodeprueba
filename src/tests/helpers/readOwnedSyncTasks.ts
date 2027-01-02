import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';

const normalizeOwner = (value?: string | null): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

// Tests inspect every persisted CUDYR archive outbox task owned by the given session.
export const readOwnedSyncTasks = async (ownerKey: string | null) => {
  const expected = normalizeOwner(ownerKey);
  return (await hospitalDB.syncQueue.toArray()).filter(
    task => normalizeOwner(task.ownerKey) === expected
  );
};
