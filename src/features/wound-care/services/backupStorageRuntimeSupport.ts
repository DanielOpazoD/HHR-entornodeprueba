import type { StorageRuntime } from '@/services/firebase-runtime/storageRuntime';
import { classifyStorageError } from '@/services/storage/storageErrorPolicy';

export type BackupStorageMutationStatus =
  'success' | 'permission_denied' | 'not_found' | 'invalid_date' | 'timeout' | 'unknown';

export type BackupStorageMutationResult<T = null> =
  | { status: 'success'; data: T }
  | { status: BackupStorageMutationStatus; error: unknown; data: null };

export const assertStorageAvailable = (
  storageInstance: unknown,
  serviceName: string,
  operation: string
): void => {
  if (storageInstance) return;
  throw new Error(`[${serviceName}] Firebase Storage not initialized for ${operation}`);
};

export const resolveBackupStorage = async (
  runtime: Pick<StorageRuntime, 'ready' | 'getStorage'>
) => {
  await runtime.ready;
  return runtime.getStorage();
};

export const createBackupMutationResultFromError = <T = null>(
  error: unknown,
  options: { invalidDate?: boolean } = {}
): BackupStorageMutationResult<T> => {
  if (options.invalidDate) {
    return { status: 'invalid_date', error, data: null };
  }

  const category = classifyStorageError(error);
  return {
    status:
      category === 'permission_denied'
        ? 'permission_denied'
        : category === 'not_found'
          ? 'not_found'
          : category === 'timeout'
            ? 'timeout'
            : 'unknown',
    error,
    data: null,
  };
};

export const resolveDeleteMutationStatus = (error: unknown): BackupStorageMutationStatus =>
  classifyStorageError(error) === 'permission_denied' ? 'permission_denied' : 'not_found';
