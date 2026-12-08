/**
 * PDF Storage Service
 * Handles uploading and managing PDF files in Firebase Storage
 *
 * Storage structure:
 * entregas-enfermeria/
 *   2026/
 *     01/
 *       2026-01-03_turno-largo.pdf
 *       2026-01-03_turno-noche.pdf
 */

import { ref, uploadBytes, getDownloadURL, deleteObject, getMetadata } from 'firebase/storage';
import { defaultBackupStorageRuntime } from '@/services/firebase-runtime/backupRuntime';
import type { BackupStorageRuntime } from '@/services/firebase-runtime/backupRuntime';
import {
  createListYears,
  createListMonths,
  createListFilesInMonthWithReport,
} from './baseStorageService';
import type { StoredPdfFile } from '@/types/backupArtifacts';
import {
  isExpectedStorageLookupMiss,
  shouldLogStorageError,
  resolveStorageLookupStatus,
  toStorageOperationalError,
} from './storageErrorPolicy';
import { isBackupDateValidationError, parseBackupDateParts } from './storageContracts';
import { measureStorageOperation } from './storageObservability';
import { assertStorageAvailable } from './storageAvailability';
import { createStorageLookupResult, type StorageLookupResult } from './storageLookupContracts';
import { recordOperationalErrorTelemetry } from '@/services/observability/operationalTelemetryOutcomeRecorder';
import { recordOperationalTelemetry } from '@/services/observability/operationalTelemetryRecorder';
import { createScopedLogger } from '@/services/utils/loggerScope';

const pdfStorageLogger = createScopedLogger('PdfStorage');
import {
  createBackupMutationResultFromError,
  resolveBackupStorage,
  resolveDeleteMutationStatus,
  runStorageLookupWithTimeout,
  type BackupStorageMutationResult,
} from '@/services/backup/backupStorageRuntimeSupport';

// ============= Constants =============

const STORAGE_ROOT = 'entregas-enfermeria';

// ============= Helper Functions =============

/**
 * Generate file path for a PDF
 */
const generatePdfPath = (date: string, shiftType: 'day' | 'night'): string => {
  const { year, month, day } = parseBackupDateParts(date, 'PdfStorage');
  const shiftLabel = shiftType === 'day' ? 'Largo' : 'Noche';
  const formattedDate = `${day}-${month}-${year}`;
  const filename = `${formattedDate} - Turno ${shiftLabel}.pdf`;
  return `${STORAGE_ROOT}/${year}/${month}/${filename}`;
};

/**
 * Parse file path to extract metadata
 */
const parseFilePath = (path: string): { date: string; shiftType: 'day' | 'night' } | null => {
  // Try new format: DD-MM-YYYY - Turno Largo.pdf
  const [, newDay, newMonth, newYear, newShift] =
    path.match(/(\d{2})-(\d{2})-(\d{4}) - Turno (Largo|Noche)\.pdf$/) ?? [];
  if (newDay && newMonth && newYear && newShift) {
    return {
      date: `${newYear}-${newMonth}-${newDay}`, // Convert back to YYYY-MM-DD
      shiftType: newShift === 'Largo' ? 'day' : 'night',
    };
  }

  // Fallback to old format: YYYY-MM-DD_turno-largo.pdf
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
  deletePdfWithResult: (
    date: string,
    shiftType: 'day' | 'night'
  ) => Promise<BackupStorageMutationResult>;
  getPdfUrl: (date: string, shiftType: 'day' | 'night') => Promise<string | null>;
  pdfExists: (date: string, shiftType: 'day' | 'night') => Promise<boolean>;
  pdfExistsDetailed: (date: string, shiftType: 'day' | 'night') => Promise<StorageLookupResult>;
}

// ============= Core Functions =============

/**
 * Upload a PDF to Firebase Storage
 */
export const createPdfStorageService = (
  runtime: BackupStorageRuntime = defaultBackupStorageRuntime
): PdfStorageService => {
  const uploadPdfWithResult = async (
    pdfBlob: Blob,
    date: string,
    shiftType: 'day' | 'night'
  ): Promise<BackupStorageMutationResult<string>> => {
    try {
      pdfStorageLogger.debug(`Starting PDF upload for ${date}`);
      const storage = await resolveBackupStorage(runtime);
      assertStorageAvailable(storage, 'PdfStorage', 'uploadPdf');

      const filePath = generatePdfPath(date, shiftType);
      const storageRef = ref(storage, filePath);

      const user = runtime.auth.currentUser;
      const metadata = {
        contentType: 'application/pdf',
        cacheControl: 'private, no-store',
        customMetadata: {
          date,
          shiftType,
          uploadedBy: user?.email || 'unknown',
          uploadedAt: new Date().toISOString(),
        },
      };

      await uploadBytes(storageRef, pdfBlob, metadata);
      const downloadUrl = await getDownloadURL(storageRef);

      pdfStorageLogger.debug(`PDF upload complete: ${filePath}`);
      return { status: 'success', data: downloadUrl };
    } catch (error) {
      if (isBackupDateValidationError(error)) {
        return createBackupMutationResultFromError<string>(error, { invalidDate: true });
      }
      return createBackupMutationResultFromError<string>(error);
    }
  };

  const deletePdfWithResult = async (
    date: string,
    shiftType: 'day' | 'night'
  ): Promise<BackupStorageMutationResult> => {
    const storage = await resolveBackupStorage(runtime);
    let filePath: string;
    try {
      filePath = generatePdfPath(date, shiftType);
    } catch (error) {
      if (isBackupDateValidationError(error)) {
        return createBackupMutationResultFromError(error, { invalidDate: true });
      }
      return createBackupMutationResultFromError(error);
    }
    const storageRef = ref(storage, filePath);
    try {
      await deleteObject(storageRef);
      pdfStorageLogger.debug(`PDF deleted: ${filePath}`);
      return { status: 'success', data: null };
    } catch (error: unknown) {
      if (isExpectedStorageLookupMiss(error)) {
        return {
          status: resolveDeleteMutationStatus(error),
          error,
          data: null,
        };
      }
      return createBackupMutationResultFromError(error);
    }
  };

  const pdfExistsDetailed = async (
    date: string,
    shiftType: 'day' | 'night'
  ): Promise<StorageLookupResult> => {
    pdfStorageLogger.debug(`Checking PDF existence: ${date} ${shiftType}`);

    const TIMEOUT_MS = 4000;
    const checkPromise = measureStorageOperation(
      'pdfExists',
      async (): Promise<StorageLookupResult> => {
        try {
          const storage = await resolveBackupStorage(runtime);

          const filePath = generatePdfPath(date, shiftType);
          const storageRef = ref(storage, filePath);

          await getMetadata(storageRef);
          pdfStorageLogger.debug(`Found PDF: ${filePath}`);
          return createStorageLookupResult(true, 'available');
        } catch (error: unknown) {
          if (isExpectedStorageLookupMiss(error) || isBackupDateValidationError(error)) {
            return createStorageLookupResult(
              false,
              resolveStorageLookupStatus(error, {
                invalidDate: isBackupDateValidationError(error),
              })
            );
          }
          if (shouldLogStorageError(error)) {
            recordOperationalErrorTelemetry(
              'backup',
              'pdf_exists_detailed',
              error,
              toStorageOperationalError(error, {
                code: 'pdf_exists_lookup_failed',
                message: `No fue posible verificar el PDF ${date}/${shiftType}.`,
                context: { date, shiftType },
                userSafeMessage: 'No fue posible verificar la disponibilidad del PDF.',
              }),
              { context: { date, shiftType } }
            );
          }
          return createStorageLookupResult(false, resolveStorageLookupStatus(error));
        }
      },
      { context: `${date}:${shiftType}` }
    );

    return runStorageLookupWithTimeout(checkPromise, TIMEOUT_MS, () => {
      recordOperationalTelemetry({
        category: 'backup',
        operation: 'pdf_exists_timeout',
        status: 'degraded',
        date,
        issues: ['La verificacion del PDF excedio el tiempo esperado.'],
        context: { shiftType },
      });
    });
  };

  return {
    uploadPdf: async (pdfBlob, date, shiftType): Promise<string> => {
      const result = await uploadPdfWithResult(pdfBlob, date, shiftType);
      if (result.status !== 'success') {
        throw result.error;
      }
      return result.data as string;
    },
    uploadPdfWithResult,
    deletePdf: async (date, shiftType): Promise<void> => {
      const result = await deletePdfWithResult(date, shiftType);
      if (
        result.status !== 'success' &&
        result.status !== 'not_found' &&
        result.status !== 'invalid_date'
      ) {
        throw result.error;
      }
    },
    deletePdfWithResult,
    getPdfUrl: async (date, shiftType): Promise<string | null> => {
      const storage = await resolveBackupStorage(runtime);
      try {
        const filePath = generatePdfPath(date, shiftType);
        const storageRef = ref(storage, filePath);
        return await getDownloadURL(storageRef);
      } catch (error: unknown) {
        if (isExpectedStorageLookupMiss(error) || isBackupDateValidationError(error)) {
          return null;
        }
        throw error;
      }
    },
    pdfExists: async (date, shiftType): Promise<boolean> => {
      const result = await pdfExistsDetailed(date, shiftType);
      return result.exists;
    },
    pdfExistsDetailed,
  };
};

const service = createPdfStorageService();
export const uploadPdf = service.uploadPdf;
export const uploadPdfWithResult = service.uploadPdfWithResult;
export const deletePdf = service.deletePdf;
export const deletePdfWithResult = service.deletePdfWithResult;
export const getPdfUrl = service.getPdfUrl;
export const pdfExists = service.pdfExists;
export const pdfExistsDetailed = service.pdfExistsDetailed;

/**
 * List all years with PDFs (using base service)
 */
export const listYears = createListYears(STORAGE_ROOT);

/**
 * List all months in a year (using base service)
 */
export const listMonths = createListMonths(STORAGE_ROOT);

/**
 * List all files in a month, with the report of what could not be read.
 */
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
