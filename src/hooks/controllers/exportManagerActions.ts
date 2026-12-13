import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { ApplicationOutcome } from '@/shared/contracts/applicationOutcomeTypes';
import type { BackupHandoffPdfOutput } from '@/application/backup-export/backupExportArchiveContracts';
import type { ControllerConfirmDescriptor } from '@/shared/contracts/controllers/confirmDescriptor';
import {
  prepareRecordExport,
  type ExportReadiness,
} from '@/hooks/controllers/exportReadinessController';
import { recordOperationalOutcome } from '@/services/observability/operationalTelemetryOutcomeRecorder';

const loadBackupArchiveUseCases = () =>
  import('@/application/backup-export/backupExportArchiveUseCases');
const loadBackupExportPresentation = () =>
  import('@/hooks/controllers/backupExportOutcomeController');
const loadBackupHandoffConfirmDescriptor = async () =>
  import('@/hooks/controllers/exportManagerConfirmController').then(
    module => module.buildBackupHandoffConfirmDescriptor
  );

export interface ExportManagerNotifications {
  success: (title: string, message?: string) => void;
  warning: (title: string, message?: string) => void;
  error: (title: string, message?: string) => void;
}

export interface ExportManagerPrepareContext {
  currentDateString: string;
  flushBeforeExport?: () => Promise<ExportReadiness>;
  readRecord: () => DailyRecord | null;
  readDate: () => string;
  warning: (title: string, message?: string) => void;
}

const prepareExport = (ctx: ExportManagerPrepareContext) =>
  prepareRecordExport({
    expectedDate: ctx.currentDateString,
    flushBeforeExport: ctx.flushBeforeExport,
    readRecord: ctx.readRecord,
    readDate: ctx.readDate,
    warning: ctx.warning,
  });

const resolveBackupHandoffNoticeOptions = (
  outcome: ApplicationOutcome<BackupHandoffPdfOutput | null>,
  selectedShift: 'day' | 'night'
) => ({
  successTitle: selectedShift === 'night' ? 'Respaldos guardados' : 'Respaldo PDF guardado',
  successMessage: selectedShift === 'night' ? 'PDF + CUDYR mensual' : undefined,
  partialTitle:
    outcome.reason === 'backup_handoff_cudyr_storage_failed'
      ? 'PDF guardado; CUDYR pendiente'
      : 'Respaldo PDF guardado con observaciones',
  failedTitle:
    outcome.reason === 'backup_handoff_pdf_storage_failed'
      ? 'No se guardó el respaldo PDF'
      : 'Error al guardar el respaldo PDF',
  fallbackErrorMessage: 'Error al guardar el respaldo PDF',
});

export const runExportHandoffPdfAction = async ({
  isCurrent,
  prepareContext,
  selectedShift,
  currentModule,
  notifications,
}: {
  isCurrent: () => boolean;
  prepareContext: ExportManagerPrepareContext;
  selectedShift: 'day' | 'night';
  currentModule: string;
  notifications: ExportManagerNotifications;
}): Promise<void> => {
  const prepared = await prepareExport(prepareContext);
  if (!prepared?.record || !isCurrent()) return;
  const exportRecord = prepared.record;
  const { executeExportHandoffPdf } = await loadBackupArchiveUseCases();

  if (!isCurrent()) return;
  const outcome = await executeExportHandoffPdf({
    record: exportRecord,
    canPrint: () => isCurrent() && prepared.canPrint(),
    selectedShift,
  });
  if (!isCurrent()) return;
  recordOperationalOutcome('export', 'export_handoff_pdf', outcome, {
    date: exportRecord?.date,
    context: { shift: selectedShift, module: currentModule },
    allowSuccess: true,
  });
  if (outcome.status === 'success') {
    return;
  }

  const { presentBackupExportOutcome, dispatchExportManagerNotice } =
    await loadBackupExportPresentation();
  if (!isCurrent()) return;
  const notice = presentBackupExportOutcome(outcome, {
    successTitle: 'PDF generado',
    partialTitle: 'Impresión abierta con observaciones',
    failedTitle: 'Error al abrir la impresión',
    fallbackErrorMessage: 'Error al abrir la impresión. Por favor intente nuevamente.',
  });
  dispatchExportManagerNotice(notice, notifications);
};

export const runBackupCensusExcelAction = async ({
  isCurrent,
  prepareContext,
  selectedYear,
  selectedMonth,
  selectedDay,
  currentDateString,
  setIsArchived,
  notifications,
}: {
  prepareContext: ExportManagerPrepareContext;
  isCurrent: () => boolean;
  selectedYear: number;
  selectedMonth: number;
  selectedDay: number;
  currentDateString: string;
  setIsArchived: (archived: boolean) => void;
  notifications: ExportManagerNotifications;
}): Promise<void> => {
  const prepared = await prepareExport(prepareContext);
  if (!prepared?.record || !isCurrent()) return;
  const stillValid = () => isCurrent() && prepared.canPrint();
  const { executeBackupCensusExcel } = await loadBackupArchiveUseCases();
  if (!isCurrent()) return;
  const outcome = await executeBackupCensusExcel({
    isCurrent: stillValid,
    selectedYear,
    selectedMonth,
    selectedDay,
    currentDateString,
    record: prepared.record,
  });
  if (!isCurrent()) return;
  recordOperationalOutcome('backup', 'backup_census_excel', outcome, {
    date: currentDateString,
    allowSuccess: true,
  });
  const { presentBackupExportOutcome, dispatchExportManagerNotice } =
    await loadBackupExportPresentation();
  if (!stillValid()) return;
  const notice = presentBackupExportOutcome(outcome, {
    successTitle: 'Excel archivado',
    successMessage: `Guardado para ${currentDateString}`,
    partialTitle: 'Excel archivado con observaciones',
    failedTitle: 'Error al realizar el respaldo en la nube',
    fallbackErrorMessage: 'Error al realizar el respaldo en la nube',
  });
  if (outcome.status === 'success' || outcome.status === 'partial') {
    setIsArchived(true);
  }
  dispatchExportManagerNotice(notice, notifications);
};

export const runBackupHandoffPdfAction = async ({
  isCurrent,
  prepareContext,
  selectedShift,
  isArchived,
  print,
  confirm,
  setIsBackingUp,
  setIsArchived,
  notifications,
}: {
  isCurrent: () => boolean;
  prepareContext: ExportManagerPrepareContext;
  selectedShift: 'day' | 'night';
  isArchived: boolean;
  print: boolean;
  confirm: (descriptor: ControllerConfirmDescriptor) => Promise<boolean>;
  setIsBackingUp: (value: boolean) => void;
  setIsArchived: (archived: boolean) => void;
  notifications: ExportManagerNotifications;
}): Promise<void> => {
  const exportRecord = prepareContext.readRecord();
  if (!exportRecord) return;

  if (!print) {
    const buildBackupHandoffConfirmDescriptor = await loadBackupHandoffConfirmDescriptor();
    if (!isCurrent()) return;
    const confirmed = await confirm(
      buildBackupHandoffConfirmDescriptor({
        recordDate: exportRecord.date,
        selectedShift,
        isArchived,
      })
    );
    if (!confirmed || !isCurrent()) return;
  }

  setIsBackingUp(true);
  try {
    const prepared = await prepareExport(prepareContext);
    if (!prepared?.record || !isCurrent()) return;
    const stableRecord = prepared.record;
    const { executeBackupHandoffPdf } = await loadBackupArchiveUseCases();
    if (!isCurrent()) return;
    const outcome = await executeBackupHandoffPdf({
      record: stableRecord,
      print,
      canPrint: () => isCurrent() && prepared.canPrint(),
      selectedShift,
    });
    if (!isCurrent()) return;
    recordOperationalOutcome('backup', 'backup_handoff_pdf', outcome, {
      date: stableRecord?.date,
      context: { shift: selectedShift },
      allowSuccess: true,
    });
    const { presentBackupExportOutcome, dispatchExportManagerNotice } =
      await loadBackupExportPresentation();
    if (!isCurrent()) return;
    const notice = presentBackupExportOutcome(
      outcome,
      resolveBackupHandoffNoticeOptions(outcome, selectedShift)
    );
    if (outcome.status === 'success' || outcome.status === 'partial') {
      setIsArchived(true);
    }
    dispatchExportManagerNotice(notice, notifications);
  } finally {
    setIsBackingUp(false);
  }
};
