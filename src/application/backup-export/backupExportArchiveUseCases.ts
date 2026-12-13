import { guardAuthoringSession } from '@/services/session/authoringSession';
import {
  createApplicationFailed,
  createApplicationPartial,
  createApplicationSuccess,
} from '@/shared/contracts/applicationOutcomeFactories';
import type { ApplicationOutcome } from '@/shared/contracts/applicationOutcomeTypes';
import type {
  BackupStorageMutationResult,
  BackupStorageMutationStatus,
} from '@/services/backup/backupStorageRuntimeSupport';

import { defaultDailyRecordReadPort } from '@/application/ports/dailyRecordPort';
import { defaultCensusEmailDeliveryPort } from '@/application/ports/censusEmailPort';
import { resolveHandoffShiftStaff } from '@/services/staff/dailyRecordStaffing';
import type { CensusExportRecord } from '@/shared/contracts/censusExportRecord';
import { getShiftSchedule } from '@/utils/clinicalDayUtils';
import { validateCriticalFields } from '@/services/validation/criticalFieldsValidator';
import {
  type BackupCensusExcelInput,
  type BackupHandoffPdfInput,
  type BackupHandoffPdfOutput,
  type ExportHandoffPdfInput,
  normalizeBackupHandoffPdfInput,
  normalizeBackupCensusExcelInput,
  normalizeExportHandoffPdfInput,
  validateBackupHandoffPdfInput,
  validateBackupCensusExcelInput,
  validateExportHandoffPdfInput,
} from './backupExportArchiveContracts';

const mergeMonthlyRecordsForBackup = (
  monthRecords: CensusExportRecord[],
  currentRecord: CensusExportRecord | null,
  currentDateString: string,
  limitDate: string
): CensusExportRecord[] => {
  const filteredRecords = monthRecords
    .filter(record => record.date <= limitDate)
    .sort((left, right) => left.date.localeCompare(right.date));

  if (currentRecord && !filteredRecords.some(record => record.date === currentDateString)) {
    filteredRecords.push(currentRecord);
    filteredRecords.sort((left, right) => left.date.localeCompare(right.date));
  }

  return filteredRecords;
};

export interface BackupCensusExcelOutput {
  archivedDate: string;
  recordCount: number;
}

export const executeBackupCensusExcel = async (
  input: BackupCensusExcelInput
): Promise<ApplicationOutcome<BackupCensusExcelOutput | null>> => {
  const normalizedInput = normalizeBackupCensusExcelInput(input);
  const inputIssues = validateBackupCensusExcelInput(normalizedInput);
  if (inputIssues.length > 0) {
    return createApplicationFailed(null, inputIssues, {
      reason: 'backup_census_excel_invalid_input',
      userSafeMessage: 'Revisa la fecha seleccionada antes de guardar el respaldo.',
      retryable: false,
      severity: 'info',
    });
  }

  try {
    const monthRecords = await defaultDailyRecordReadPort.getMonthRecords(
      normalizedInput.selectedYear,
      normalizedInput.selectedMonth
    );
    const limitDate = `${normalizedInput.selectedYear}-${String(normalizedInput.selectedMonth + 1).padStart(2, '0')}-${String(
      normalizedInput.selectedDay
    ).padStart(2, '0')}`;

    const filteredRecords = mergeMonthlyRecordsForBackup(
      monthRecords,
      normalizedInput.record,
      normalizedInput.currentDateString,
      limitDate
    );

    if (filteredRecords.length === 0) {
      return createApplicationFailed(null, [
        { kind: 'validation', message: 'No hay registros para archivar.' },
      ]);
    }

    const { buildCensusMasterBinary } = await import('@/services/exporters/censusMasterWorkbook');
    const binary = await buildCensusMasterBinary(filteredRecords);
    const blob = new Blob([binary], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });

    const uploadResult = await defaultCensusEmailDeliveryPort.uploadBackupWithResult(
      blob,
      normalizedInput.currentDateString
    );
    if (uploadResult.status !== 'success') {
      return createApplicationFailed(null, uploadResult.issues);
    }

    return createApplicationSuccess({
      archivedDate: normalizedInput.currentDateString,
      recordCount: filteredRecords.length,
    });
  } catch (error) {
    return createApplicationFailed(null, [
      {
        kind: 'unknown',
        message:
          error instanceof Error ? error.message : 'Error al realizar el respaldo en la nube',
      },
    ]);
  }
};

export const executeExportHandoffPdf = async (
  input: ExportHandoffPdfInput
): Promise<ApplicationOutcome<Blob | null>> => {
  const normalizedInput = normalizeExportHandoffPdfInput(input);
  const inputIssues = validateExportHandoffPdfInput(normalizedInput);
  if (inputIssues.length > 0) {
    return createApplicationFailed(null, inputIssues, {
      reason: 'backup_export_handoff_pdf_invalid_input',
      userSafeMessage: 'Revisa el registro seleccionado antes de exportar el PDF.',
      retryable: false,
      severity: 'info',
    });
  }
  if (!normalizedInput.record) {
    return createApplicationFailed(
      null,
      [
        {
          kind: 'validation',
          code: 'backup/handoff-export-missing-record',
          message: 'No handoff record is available for PDF export.',
        },
      ],
      {
        reason: 'backup_export_handoff_pdf_invalid_input',
        userSafeMessage: 'Revisa el registro seleccionado antes de exportar el PDF.',
        retryable: false,
        severity: 'info',
      }
    );
  }

  try {
    const session = guardAuthoringSession();
    // Handoff local export must use the generated PDF pipeline instead of window.print()
    // so pagination stays stable ("Pagina X de Y") across localhost/Netlify/browser contexts.
    const { generateHandoffPdf } = await import('@/services/pdf/handoffPdfGenerator');
    const schedule = getShiftSchedule(normalizedInput.record.date);
    session.check();
    const pdf = await generateHandoffPdf(
      normalizedInput.record,
      Boolean(normalizedInput.isMedical),
      normalizedInput.selectedShift,
      schedule,
      () => session.isCurrent() && (input.canPrint?.() ?? true)
    );
    return createApplicationSuccess(pdf);
  } catch (error) {
    return createApplicationFailed(null, [
      {
        kind: 'unknown',
        message: error instanceof Error ? error.message : 'Error al generar el PDF.',
      },
    ]);
  }
};

const BACKUP_STORAGE_MESSAGES: Record<
  BackupStorageMutationStatus,
  { message: string; retryable: boolean }
> = {
  success: {
    message: 'Respaldo guardado correctamente.',
    retryable: false,
  },
  permission_denied: {
    message: 'No tienes permisos para guardar este respaldo.',
    retryable: false,
  },
  not_found: {
    message: 'No se encontró el destino del respaldo.',
    retryable: true,
  },
  invalid_date: {
    message: 'La fecha del respaldo no es válida.',
    retryable: false,
  },
  timeout: {
    message: 'El respaldo tardó demasiado en responder.',
    retryable: true,
  },
  unknown: {
    message: 'No fue posible guardar el respaldo.',
    retryable: true,
  },
};

const backupStorageIssueKind = (status: BackupStorageMutationStatus) => {
  if (status === 'permission_denied') return 'permission';
  if (status === 'invalid_date') return 'validation';
  if (status === 'not_found') return 'not_found';
  if (status === 'timeout') return 'remote_blocked';
  return 'unknown';
};

const createBackupStorageIssue = (
  code: string,
  result: Exclude<BackupStorageMutationResult<unknown>, { status: 'success' }>,
  userSafeMessage: string
) => {
  const fallback = BACKUP_STORAGE_MESSAGES[result.status];
  return {
    kind: backupStorageIssueKind(result.status),
    code,
    message: result.error instanceof Error ? result.error.message : fallback.message,
    userSafeMessage,
    retryable: fallback.retryable,
    severity:
      result.status === 'permission_denied' || result.status === 'invalid_date'
        ? 'warning'
        : 'error',
    technicalContext: { storageStatus: result.status },
  } as const;
};

const isBackupStorageFailure = <T>(
  result: BackupStorageMutationResult<T>
): result is Exclude<BackupStorageMutationResult<T>, { status: 'success' }> =>
  result.status !== 'success';

export const executeBackupHandoffPdf = async (
  input: BackupHandoffPdfInput
): Promise<ApplicationOutcome<BackupHandoffPdfOutput | null>> => {
  const normalizedInput = normalizeBackupHandoffPdfInput(input);
  const inputIssues = validateBackupHandoffPdfInput(normalizedInput);
  if (inputIssues.length > 0) {
    return createApplicationFailed(null, inputIssues, {
      reason: 'backup_handoff_pdf_invalid_input',
      userSafeMessage: 'Revisa el registro y la fecha antes de guardar el respaldo.',
      retryable: false,
      severity: 'info',
    });
  }
  if (!normalizedInput.record) {
    return createApplicationFailed(
      null,
      [
        {
          kind: 'validation',
          code: 'backup/handoff-backup-missing-record',
          message: 'No handoff record is available for backup.',
        },
      ],
      {
        reason: 'backup_handoff_pdf_invalid_input',
        userSafeMessage: 'Revisa el registro y la fecha antes de guardar el respaldo.',
        retryable: false,
        severity: 'info',
      }
    );
  }

  const session = guardAuthoringSession();
  let printedPdf: Blob | null = null;
  if (input.print) {
    const result = await executeExportHandoffPdf(normalizedInput);
    if (result.status !== 'success' || !result.data)
      return createApplicationFailed(null, result.issues, {
        userSafeMessage: result.userSafeMessage,
      });
    printedPdf = result.data;
  }
  const { delivers, receives } = resolveHandoffShiftStaff(
    normalizedInput.record,
    normalizedInput.selectedShift
  );
  if (delivers.length === 0 || receives.length === 0) {
    return createApplicationFailed(null, [
      {
        kind: 'validation',
        message: 'Selecciona enfermera que entrega y recibe antes de guardar',
      },
    ]);
  }

  const validation = validateCriticalFields(normalizedInput.record);
  if (!validation.isValid) {
    return createApplicationFailed(null, [
      {
        kind: 'validation',
        message: 'Campos críticos incompletos. Complete los datos antes de guardar.',
      },
    ]);
  }

  try {
    const [{ createHandoffPdfBlob }, { uploadPdfWithResult }] = await Promise.all([
      import('@/services/pdf/handoffPdfGenerator'),
      import('@/services/backup/pdfStorageService'),
    ]);

    const schedule = getShiftSchedule(normalizedInput.record.date);
    const pdfBlob =
      printedPdf ??
      (await createHandoffPdfBlob(
        normalizedInput.record,
        false,
        normalizedInput.selectedShift,
        schedule
      ));
    session.check();
    if (input.canPrint && !input.canPrint())
      return createApplicationFailed(null, [
        { kind: 'validation', message: 'La entrega cambió antes del respaldo.' },
      ]);
    const pdfUploadResult = await uploadPdfWithResult(
      pdfBlob,
      normalizedInput.record.date,
      normalizedInput.selectedShift
    );

    if (isBackupStorageFailure(pdfUploadResult)) {
      const issue = createBackupStorageIssue(
        'backup/pdf-upload-failed',
        pdfUploadResult,
        pdfUploadResult.status === 'permission_denied'
          ? 'No tienes permisos para guardar el respaldo PDF.'
          : 'No fue posible guardar el respaldo PDF.'
      );
      return createApplicationFailed(null, [issue], {
        reason: 'backup_handoff_pdf_storage_failed',
        userSafeMessage: issue.userSafeMessage,
        retryable: issue.retryable,
        severity: issue.severity,
        technicalContext: issue.technicalContext,
      });
    }

    if (normalizedInput.selectedShift !== 'night') {
      return createApplicationSuccess({
        shift: normalizedInput.selectedShift,
        createdCudyrBackup: false,
      });
    }

    try {
      const { generateCudyrMonthlyExcelBlob } = await import('@/services/cudyr/cudyrExportService');
      const { uploadCudyrExcelWithResult } = await import('@/services/backup/cudyrStorageService');
      const [year = Number.NaN, month = Number.NaN] = normalizedInput.record.date
        .split('-')
        .map(Number);
      session.check();
      const cudyrBlob = await generateCudyrMonthlyExcelBlob(
        year,
        month,
        normalizedInput.record.date,
        normalizedInput.record
      );
      session.check();
      const cudyrUploadResult = await uploadCudyrExcelWithResult(
        cudyrBlob,
        normalizedInput.record.date
      );
      if (isBackupStorageFailure(cudyrUploadResult)) {
        const issue = createBackupStorageIssue(
          'backup/cudyr-upload-failed',
          cudyrUploadResult,
          cudyrUploadResult.status === 'permission_denied'
            ? 'PDF guardado, pero no tienes permisos para guardar CUDYR.'
            : 'PDF guardado, pero no fue posible guardar CUDYR.'
        );
        return createApplicationPartial(
          {
            shift: normalizedInput.selectedShift,
            createdCudyrBackup: false,
          },
          [issue],
          {
            reason: 'backup_handoff_cudyr_storage_failed',
            userSafeMessage: issue.userSafeMessage,
            retryable: issue.retryable,
            severity: issue.severity,
            technicalContext: issue.technicalContext,
          }
        );
      }
      return createApplicationSuccess({
        shift: normalizedInput.selectedShift,
        createdCudyrBackup: true,
      });
    } catch (error) {
      return createApplicationPartial(
        {
          shift: normalizedInput.selectedShift,
          createdCudyrBackup: false,
        },
        [
          {
            kind: 'unknown',
            message:
              error instanceof Error
                ? `PDF guardado, CUDYR falló: ${error.message}`
                : 'PDF guardado, CUDYR falló',
          },
        ]
      );
    }
  } catch (error) {
    return createApplicationFailed(null, [
      {
        kind: 'unknown',
        message: error instanceof Error ? error.message : 'Error al guardar el respaldo PDF',
      },
    ]);
  }
};
