import {
  deleteObject,
  getDownloadURL,
  getMetadata,
  ref,
  uploadBytes,
  type FirebaseStorage,
} from 'firebase/storage';
import {
  defaultStorageRuntime,
  type StorageRuntime,
} from '@/services/firebase-runtime/storageRuntime';
import type { OperationalTelemetryOperation } from '@/shared/observability/operationalTelemetryOperations';
import { recordOperationalErrorTelemetry } from '@/services/observability/operationalTelemetryOutcomeRecorder';
import { recordOperationalTelemetry } from '@/services/observability/operationalTelemetryRecorder';
import { isBackupDateValidationError } from './storageContracts';
import {
  isExpectedStorageLookupMiss,
  resolveStorageLookupStatus,
  shouldLogStorageError,
  toStorageOperationalError,
} from './storageErrorPolicy';
import {
  createStorageLookupResult,
  withStorageLookupTimeout,
  type StorageLookupResult,
} from './storageLookupContracts';
import { measureStorageOperation } from './storageObservability';
import {
  assertStorageAvailable,
  createBackupMutationResultFromError,
  resolveBackupStorage,
  resolveDeleteMutationStatus,
  type BackupStorageMutationResult,
} from './backupStorageRuntimeSupport';

const DEFAULT_LOOKUP_TIMEOUT_MS = 4000;

export interface BackupArtifactExistsTelemetry<TArgs extends [date: string, ...unknown[]]> {
  measureName: OperationalTelemetryOperation;
  errorOperation: OperationalTelemetryOperation;
  errorCode: string;
  buildErrorMessage: (...args: TArgs) => string;
  userSafeMessage: string;
  timeoutOperation: OperationalTelemetryOperation;
  timeoutIssue: string;
  buildMeasureContext?: (...args: TArgs) => string;
  buildTelemetryContext?: (...args: TArgs) => Record<string, unknown>;
  buildTimeoutContext?: (...args: TArgs) => Record<string, unknown> | undefined;
  includeTopLevelDateOnError?: boolean;
}

export interface BackupArtifactStorageConfig<TArgs extends [date: string, ...unknown[]]> {
  serviceName: string;
  uploadOperationName: string;
  contentType: string;
  buildPath: (...args: TArgs) => string;
  buildCustomMetadata?: (
    args: TArgs,
    uploadedBy: string,
    uploadedAt: string
  ) => Record<string, string>;
  beforeUpload?: (storage: FirebaseStorage, ...args: TArgs) => Promise<void>;
  existsTelemetry: BackupArtifactExistsTelemetry<TArgs>;
  timeoutMs?: number;
}

export interface BackupArtifactStorage<TArgs extends [date: string, ...unknown[]]> {
  upload: (blob: Blob, ...args: TArgs) => Promise<string>;
  uploadWithResult: (blob: Blob, ...args: TArgs) => Promise<BackupStorageMutationResult<string>>;
  existsDetailed: (...args: TArgs) => Promise<StorageLookupResult>;
  deleteFile: (...args: TArgs) => Promise<void>;
}

/**
 * Shared Firebase Storage CRUD engine for daily backup artifacts
 * (Census Excel, CUDYR Excel, Nursing Handoff PDF).
 */
export const createBackupArtifactStorage = <TArgs extends [date: string, ...unknown[]]>(
  config: BackupArtifactStorageConfig<TArgs>,
  runtime: StorageRuntime = defaultStorageRuntime
): BackupArtifactStorage<TArgs> => {
  const timeoutMs = config.timeoutMs ?? DEFAULT_LOOKUP_TIMEOUT_MS;

  const uploadWithResult = async (
    blob: Blob,
    ...args: TArgs
  ): Promise<BackupStorageMutationResult<string>> => {
    try {
      const storage = await resolveBackupStorage(runtime);
      assertStorageAvailable(storage, config.serviceName, config.uploadOperationName);

      const filePath = config.buildPath(...args);
      if (config.beforeUpload) {
        await config.beforeUpload(storage, ...args);
      }

      const storageRef = ref(storage, filePath);
      const uploadedBy = runtime.auth.currentUser?.email || 'unknown';
      const uploadedAt = new Date().toISOString();
      const customMetadata = config.buildCustomMetadata
        ? config.buildCustomMetadata(args, uploadedBy, uploadedAt)
        : { date: args[0], uploadedBy, uploadedAt };

      await uploadBytes(storageRef, blob, {
        contentType: config.contentType,
        cacheControl: 'private, no-store',
        customMetadata,
      });
      const downloadUrl = await getDownloadURL(storageRef);
      return { status: 'success', data: downloadUrl };
    } catch (error) {
      if (isBackupDateValidationError(error)) {
        return createBackupMutationResultFromError<string>(error, { invalidDate: true });
      }
      return createBackupMutationResultFromError<string>(error);
    }
  };

  const existsDetailed = async (...args: TArgs): Promise<StorageLookupResult> => {
    const [date] = args;
    const { existsTelemetry } = config;
    const measureContext = existsTelemetry.buildMeasureContext?.(...args) ?? date;
    const telemetryContext = existsTelemetry.buildTelemetryContext?.(...args) ?? { date };

    const checkPromise = measureStorageOperation(
      existsTelemetry.measureName,
      async (): Promise<StorageLookupResult> => {
        try {
          const storage = await resolveBackupStorage(runtime);
          await getMetadata(ref(storage, config.buildPath(...args)));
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
              existsTelemetry.errorOperation,
              error,
              toStorageOperationalError(error, {
                code: existsTelemetry.errorCode,
                message: existsTelemetry.buildErrorMessage(...args),
                context: telemetryContext,
                userSafeMessage: existsTelemetry.userSafeMessage,
              }),
              existsTelemetry.includeTopLevelDateOnError
                ? { date, context: telemetryContext }
                : { context: telemetryContext }
            );
          }
          return createStorageLookupResult(false, resolveStorageLookupStatus(error));
        }
      },
      { context: measureContext }
    );

    return withStorageLookupTimeout(checkPromise, timeoutMs, () => {
      const timeoutContext = existsTelemetry.buildTimeoutContext?.(...args);
      recordOperationalTelemetry({
        category: 'backup',
        operation: existsTelemetry.timeoutOperation,
        status: 'degraded',
        date,
        issues: [existsTelemetry.timeoutIssue],
        ...(timeoutContext ? { context: timeoutContext } : {}),
      });
    });
  };

  const deleteWithResult = async (...args: TArgs): Promise<BackupStorageMutationResult> => {
    const storage = await resolveBackupStorage(runtime);
    let filePath: string;
    try {
      filePath = config.buildPath(...args);
    } catch (error) {
      if (isBackupDateValidationError(error)) {
        return createBackupMutationResultFromError(error, { invalidDate: true });
      }
      return createBackupMutationResultFromError(error);
    }

    try {
      await deleteObject(ref(storage, filePath));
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

  return {
    upload: async (blob, ...args) => {
      const result = await uploadWithResult(blob, ...args);
      if (result.status !== 'success') {
        throw result.error;
      }
      return result.data as string;
    },
    uploadWithResult,
    existsDetailed,
    deleteFile: async (...args) => {
      const result = await deleteWithResult(...args);
      if (
        result.status !== 'success' &&
        result.status !== 'not_found' &&
        result.status !== 'invalid_date'
      ) {
        throw result.error;
      }
    },
  };
};
