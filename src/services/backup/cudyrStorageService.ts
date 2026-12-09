/**
 * CUDYR Storage Service
 * Handles uploading CUDYR Excel files to Firebase Storage.
 *
 * Storage structure:
 * cudyr-backup/2026/01/08-01-2026 - CUDYR.xlsx
 */

import { deleteObject, getMetadata, ref } from 'firebase/storage';
import {
  defaultStorageRuntime,
  type StorageRuntime,
} from '@/services/firebase-runtime/storageRuntime';
import type { BaseStoredFile } from '@/types/backupArtifacts';
import { createBackupArtifactStorage } from './backupArtifactStorageFactory';
import type { BackupStorageMutationResult } from './backupStorageRuntimeSupport';
import { parseBackupDateParts } from './storageContracts';
import {
  createListFilesInMonthWithReport,
  createListMonths,
  createListYears,
} from './storageListFactories';
import type { StorageLookupResult } from './storageLookupContracts';

export interface StoredCudyrFile extends BaseStoredFile {
  month: string;
  year: string;
}

const STORAGE_ROOT = 'cudyr-backup';

const generateCudyrPath = (date: string): string => {
  const { year, month, day } = parseBackupDateParts(date, 'CudyrStorage');
  return `${STORAGE_ROOT}/${year}/${month}/${day}-${month}-${year} - CUDYR.xlsx`;
};

const parseFilePath = (path: string): { date: string; year: string; month: string } | null => {
  const [, newDay, newMonth, newYear] = path.match(/(\d{2})-(\d{2})-(\d{4}) - CUDYR\.xlsx$/) ?? [];
  if (newDay && newMonth && newYear) {
    return { date: `${newYear}-${newMonth}-${newDay}`, year: newYear, month: newMonth };
  }

  // Legacy format: CUDYR_DD-MM-YYYY.xlsx
  const [, oldDay, oldMonth, oldYear] = path.match(/CUDYR_(\d{2})-(\d{2})-(\d{4})\.xlsx$/) ?? [];
  if (oldDay && oldMonth && oldYear) {
    return { date: `${oldYear}-${oldMonth}-${oldDay}`, year: oldYear, month: oldMonth };
  }
  return null;
};

interface CudyrStorageService {
  uploadCudyrExcel: (excelBlob: Blob, date: string) => Promise<string>;
  uploadCudyrExcelWithResult: (
    excelBlob: Blob,
    date: string
  ) => Promise<BackupStorageMutationResult<string>>;
  cudyrExistsDetailed: (date: string) => Promise<StorageLookupResult>;
  deleteCudyrFile: (date: string) => Promise<void>;
}

export const createCudyrStorageService = (
  runtime: StorageRuntime = defaultStorageRuntime
): CudyrStorageService => {
  const storage = createBackupArtifactStorage<[date: string]>(
    {
      serviceName: 'CudyrStorage',
      uploadOperationName: 'uploadCudyrExcel',
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buildPath: generateCudyrPath,
      beforeUpload: async (storageInstance, date) => {
        try {
          const { year, month, day } = parseBackupDateParts(date, 'CudyrStorage');
          const legacyRef = ref(
            storageInstance,
            `${STORAGE_ROOT}/${year}/${month}/CUDYR_${day}-${month}-${year}.xlsx`
          );
          await getMetadata(legacyRef);
          await deleteObject(legacyRef);
        } catch {
          // Legacy file does not exist; proceed normally.
        }
      },
      existsTelemetry: {
        measureName: 'cudyrExists',
        errorOperation: 'cudyr_exists_detailed',
        errorCode: 'cudyr_exists_lookup_failed',
        buildErrorMessage: date => `No fue posible verificar el respaldo CUDYR ${date}.`,
        userSafeMessage: 'No fue posible verificar la disponibilidad del respaldo CUDYR.',
        timeoutOperation: 'cudyr_exists_timeout',
        timeoutIssue: 'La verificacion del respaldo CUDYR excedio el tiempo esperado.',
      },
    },
    runtime
  );

  return {
    uploadCudyrExcel: storage.upload,
    uploadCudyrExcelWithResult: storage.uploadWithResult,
    cudyrExistsDetailed: storage.existsDetailed,
    deleteCudyrFile: storage.deleteFile,
  };
};

const cudyrStorageService = createCudyrStorageService();
export const uploadCudyrExcel = cudyrStorageService.uploadCudyrExcel;
export const uploadCudyrExcelWithResult = cudyrStorageService.uploadCudyrExcelWithResult;
export const cudyrExistsDetailed = cudyrStorageService.cudyrExistsDetailed;
export const deleteCudyrFile = cudyrStorageService.deleteCudyrFile;

export const listCudyrYears = createListYears(STORAGE_ROOT);
export const listCudyrMonths = createListMonths(STORAGE_ROOT);
export const listCudyrFilesInMonthWithReport = createListFilesInMonthWithReport<
  StoredCudyrFile,
  { date: string; year: string; month: string }
>({
  storageRoot: STORAGE_ROOT,
  parseFilePath,
  mapToFile: (item, metadata, parsed) => {
    const [year, month, day] = parsed.date.split('-');
    return {
      name: `${day}-${month}-${year} - CUDYR.xlsx`,
      fullPath: item.fullPath,
      date: parsed.date,
      year: parsed.year,
      month: parsed.month,
      createdAt: metadata.customMetadata?.uploadedAt || metadata.timeCreated,
      size: metadata.size,
    };
  },
});
