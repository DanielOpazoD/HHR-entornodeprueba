import type { FullMetadata, StorageReference } from 'firebase/storage';
import type { StorageListReport } from '@/types/backupArtifacts';
export { mapWithConcurrency } from '@/utils/concurrency';

export interface MonthInfo {
  number: string;
  name: string;
}

export interface ListFilesConfig<T, TParsed extends { date: string } = { date: string }> {
  storageRoot: string;
  parseFilePath: (path: string) => TParsed | null;
  mapToFile: (item: StorageReference, metadata: FullMetadata, parsed: TParsed) => T;
}

export interface StorageListResult<T> {
  files: T[];
  report: StorageListReport;
}

export const DEFAULT_LIST_TIMEOUT_MS = 5000;
export const DEFAULT_FILES_TIMEOUT_MS = 15000;
export const DEFAULT_FILE_INFO_CONCURRENCY = 6;

export const createStorageListReport = (): StorageListReport => ({
  skippedNotFound: 0,
  skippedRestricted: 0,
  skippedUnknown: 0,
  skippedUnparsed: 0,
  timedOut: false,
});
