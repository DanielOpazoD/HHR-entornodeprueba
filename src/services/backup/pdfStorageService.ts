/**
 * PDF Storage Service
 * Handles uploading and managing nursing handoff PDF files in Firebase Storage.
 *
 * Storage structure:
 * entregas-enfermeria/2026/01/03-01-2026 - Turno Largo.pdf
 */

import {
  defaultStorageRuntime,
  type StorageRuntime,
} from '@/services/firebase-runtime/storageRuntime';
import type { StoredPdfFile } from '@/types/backupArtifacts';
import { createBackupArtifactStorage } from './backupArtifactStorageFactory';
import type { BackupStorageMutationResult } from './backupStorageRuntimeSupport';
import { parseBackupDateParts } from './storageContracts';
import {
  createListFilesInMonthWithReport,
  createListMonths,
  createListYears,
} from './storageListFactories';
import type { StorageLookupResult } from './storageLookupContracts';

const STORAGE_ROOT = 'entregas-enfermeria';

const generatePdfPath = (date: string, shiftType: 'day' | 'night'): string => {
  const { year, month, day } = parseBackupDateParts(date, 'PdfStorage');
  const shiftLabel = shiftType === 'day' ? 'Largo' : 'Noche';
  return `${STORAGE_ROOT}/${year}/${month}/${day}-${month}-${year} - Turno ${shiftLabel}.pdf`;
};

const parseFilePath = (path: string): { date: string; shiftType: 'day' | 'night' } | null => {
  const [, newDay, newMonth, newYear, newShift] =
    path.match(/(\d{2})-(\d{2})-(\d{4}) - Turno (Largo|Noche)\.pdf$/) ?? [];
  if (newDay && newMonth && newYear && newShift) {
    return {
      date: `${newYear}-${newMonth}-${newDay}`,
      shiftType: newShift === 'Largo' ? 'day' : 'night',
    };
  }

  // Legacy format: YYYY-MM-DD_turno-largo.pdf
  const [, oldDate, oldShift] =
    path.match(/(\d{4}-\d{2}-\d{2})_(turno-largo|turno-noche)\.pdf$/) ?? [];
  if (oldDate && oldShift) {
    return {
      date: oldDate,
      shiftType: oldShift === 'turno-largo' ? 'day' : 'night',
    };
  }
  return null;
};

interface PdfStorageService {
  uploadPdf: (pdfBlob: Blob, date: string, shiftType: 'day' | 'night') => Promise<string>;
  uploadPdfWithResult: (
    pdfBlob: Blob,
    date: string,
    shiftType: 'day' | 'night'
  ) => Promise<BackupStorageMutationResult<string>>;
  deletePdf: (date: string, shiftType: 'day' | 'night') => Promise<void>;
  pdfExistsDetailed: (date: string, shiftType: 'day' | 'night') => Promise<StorageLookupResult>;
}

export const createPdfStorageService = (
  runtime: StorageRuntime = defaultStorageRuntime
): PdfStorageService => {
  const storage = createBackupArtifactStorage<[date: string, shiftType: 'day' | 'night']>(
    {
      serviceName: 'PdfStorage',
      uploadOperationName: 'uploadPdf',
      contentType: 'application/pdf',
      buildPath: generatePdfPath,
      buildCustomMetadata: ([date, shiftType], uploadedBy, uploadedAt) => ({
        date,
        shiftType,
        uploadedBy,
        uploadedAt,
      }),
      existsTelemetry: {
        measureName: 'pdfExists',
        errorOperation: 'pdf_exists_detailed',
        errorCode: 'pdf_exists_lookup_failed',
        buildErrorMessage: (date, shiftType) =>
          `No fue posible verificar el PDF ${date}/${shiftType}.`,
        userSafeMessage: 'No fue posible verificar la disponibilidad del PDF.',
        timeoutOperation: 'pdf_exists_timeout',
        timeoutIssue: 'La verificacion del PDF excedio el tiempo esperado.',
        buildMeasureContext: (date, shiftType) => `${date}:${shiftType}`,
        buildTelemetryContext: (date, shiftType) => ({ date, shiftType }),
        buildTimeoutContext: (_date, shiftType) => ({ shiftType }),
      },
    },
    runtime
  );

  return {
    uploadPdf: storage.upload,
    uploadPdfWithResult: storage.uploadWithResult,
    deletePdf: storage.deleteFile,
    pdfExistsDetailed: storage.existsDetailed,
  };
};

const service = createPdfStorageService();
export const uploadPdf = service.uploadPdf;
export const uploadPdfWithResult = service.uploadPdfWithResult;
export const deletePdf = service.deletePdf;
export const pdfExistsDetailed = service.pdfExistsDetailed;

export const listYears = createListYears(STORAGE_ROOT);
export const listMonths = createListMonths(STORAGE_ROOT);
export const listFilesInMonthWithReport = createListFilesInMonthWithReport<
  StoredPdfFile,
  { date: string; shiftType: 'day' | 'night' }
>({
  storageRoot: STORAGE_ROOT,
  parseFilePath,
  mapToFile: (item, metadata, parsed) => ({
    name: item.name,
    fullPath: item.fullPath,
    date: parsed.date,
    shiftType: parsed.shiftType,
    createdAt: metadata.customMetadata?.uploadedAt || metadata.timeCreated,
    size: metadata.size,
  }),
});
