import { getDownloadURL, ref } from 'firebase/storage';
import {
  defaultBackupStorageRuntime,
  type BackupStorageRuntime,
} from '@/services/firebase-runtime/backupRuntime';
import { classifyStorageError } from '@/services/backup/storageErrorPolicy';
import type { StorageLookupResult } from '@/services/backup/storageLookupContracts';
import {
  withStorageDeadline,
  withStorageLookupTimeout,
} from '@/services/backup/storageLookupContracts';
import { DEFAULT_FILES_TIMEOUT_MS } from '@/services/backup/storageListSupport';

export type BackupStorageMutationStatus =
  | 'success'
  | 'permission_denied'
  | 'not_found'
  | 'invalid_date'
  | 'timeout'
  | 'unknown';

export type BackupStorageMutationResult<T = null> =
  | { status: 'success'; data: T }
  | { status: BackupStorageMutationStatus; error: unknown; data: null };

export const resolveBackupStorage = async (
  runtime: Pick<BackupStorageRuntime, 'ready' | 'getStorage'>
) => {
  await runtime.ready;
  return runtime.getStorage();
};

export const readBackupDownloadUrl = async (
  fullPath: string,
  isCurrent: () => boolean,
  runtime: Pick<BackupStorageRuntime, 'ready' | 'getStorage'> = defaultBackupStorageRuntime
): Promise<string> => {
  const read = async () => {
    const storage = await resolveBackupStorage(runtime);
    if (!isCurrent()) throw new Error('Consulta cancelada.');
    return getDownloadURL(ref(storage, fullPath));
  };
  try {
    return await withStorageDeadline(read(), DEFAULT_FILES_TIMEOUT_MS, () => {
      throw new Error('La consulta del enlace excedió el tiempo de espera.');
    });
  } catch (error) {
    const category = classifyStorageError(error);
    if (category === 'not_found') {
      throw new Error('El archivo ya no está disponible en el respaldo.');
    }
    if (category === 'permission_denied' || category === 'unauthenticated') {
      throw new Error('No tienes acceso al archivo de respaldo.');
    }
    throw new Error('No se pudo obtener el enlace del respaldo. Intenta nuevamente.');
  }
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

export const runStorageLookupWithTimeout = (
  promise: Promise<StorageLookupResult>,
  timeoutMs: number,
  onTimeout?: () => void
): Promise<StorageLookupResult> => withStorageLookupTimeout(promise, timeoutMs, onTimeout);
