/**
 * Census Storage Service
 * Handles uploading and managing Census Excel files in Firebase Storage.
 */

import {
  defaultStorageRuntime,
  type StorageRuntime,
} from '@/services/firebase-runtime/storageRuntime';
import type { BaseStoredFile } from '@/types/backupArtifacts';
import { createBackupArtifactStorage } from './backupArtifactStorageFactory';
import { parseBackupDateParts } from './storageContracts';
import {
  createListFilesInMonthWithReport,
  createListMonths,
  createListYears,
} from './storageListFactories';
import type { StorageLookupResult } from './storageLookupContracts';

const STORAGE_ROOT = 'censo-diario';

const generateCensusPath = (date: string): string => {
  const { year, month, day } = parseBackupDateParts(date, 'CensusStorage');
  return `${STORAGE_ROOT}/${year}/${month}/${day}-${month}-${year} - Censo Diario.xlsx`;
};

const parseFilePath = (path: string): { date: string } | null => {
  const match = path.match(/(\d{2})-(\d{2})-(\d{4}) - Censo Diario\.xlsx$/);
  if (!match) return null;
  return { date: `${match[3]}-${match[2]}-${match[1]}` };
};

interface CensusStorageService {
  uploadCensus: (excelBlob: Blob, date: string) => Promise<string>;
  checkCensusExistsDetailed: (date: string) => Promise<StorageLookupResult>;
  deleteCensusFile: (date: string) => Promise<void>;
}

export const createCensusStorageService = (
  runtime: StorageRuntime = defaultStorageRuntime
): CensusStorageService => {
  const storage = createBackupArtifactStorage<[date: string]>(
    {
      serviceName: 'CensusStorage',
      uploadOperationName: 'uploadCensus',
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buildPath: generateCensusPath,
      existsTelemetry: {
        measureName: 'censusExists',
        errorOperation: 'census_exists_detailed',
        errorCode: 'census_exists_lookup_failed',
        buildErrorMessage: date => `No fue posible verificar el censo ${date}.`,
        userSafeMessage: 'No fue posible verificar la disponibilidad del censo.',
        timeoutOperation: 'census_exists_timeout',
        timeoutIssue: 'La verificacion del censo excedio el tiempo esperado.',
        includeTopLevelDateOnError: true,
      },
    },
    runtime
  );

  return {
    uploadCensus: storage.upload,
    checkCensusExistsDetailed: storage.existsDetailed,
    deleteCensusFile: storage.deleteFile,
  };
};

const censusStorageService = createCensusStorageService();
export const uploadCensus = censusStorageService.uploadCensus;
export const checkCensusExistsDetailed = censusStorageService.checkCensusExistsDetailed;
export const deleteCensusFile = censusStorageService.deleteCensusFile;

export const listCensusYears = createListYears(STORAGE_ROOT);
export const listCensusMonths = createListMonths(STORAGE_ROOT);
export const listCensusFilesInMonthWithReport = createListFilesInMonthWithReport<
  BaseStoredFile,
  { date: string }
>({
  storageRoot: STORAGE_ROOT,
  parseFilePath,
  mapToFile: (item, metadata, parsed) => {
    const [year, month, day] = parsed.date.split('-');
    return {
      name: `${day}-${month}-${year} - Censo Diario.xlsx`,
      fullPath: item.fullPath,
      date: parsed.date,
      createdAt: metadata.customMetadata?.uploadedAt || metadata.timeCreated,
      size: metadata.size,
    };
  },
});
