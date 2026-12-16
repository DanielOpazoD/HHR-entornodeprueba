import type { ApplicationOutcome } from '@/shared/contracts/applicationOutcomeTypes';
import type { BackupHandoffPdfOutput } from '@/application/backup-export/backupExportArchiveContracts';
import type { ControllerConfirmDescriptor } from '@/shared/contracts/controllers/confirmDescriptor';
import { prepareRecordExport } from './exportReadinessController';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import { formatBackupShiftLabel } from '@/shared/backup/backupPresentation';
import {
  presentBackupExportOutcome,
  dispatchExportManagerNotice,
} from './backupExportOutcomeController';
import { recordOperationalOutcome } from '@/services/observability/operationalTelemetryOutcomeRecorder';

const loadBackupArchiveUseCases = () =>
  import('@/application/backup-export/backupExportArchiveUseCases');

interface ExportAction {
  isCurrent: () => boolean;
  prepareContext: Parameters<typeof prepareRecordExport>[0];
  notifications: Parameters<typeof dispatchExportManagerNotice>[1];
}
type Shift = 'day' | 'night';
const prepareExport = async ({ isCurrent, prepareContext }: ExportAction) => {
  const prepared = await prepareRecordExport(prepareContext);
  if (!prepared?.record || !isCurrent()) return null;
  const actions = await loadBackupArchiveUseCases();
  return { actions, record: prepared.record, canPrint: () => isCurrent() && prepared.canPrint() };
};

export const buildBackupHandoffConfirmDescriptor = ({
  recordDate,
  selectedShift,
  isArchived,
}: {
  recordDate: string;
  selectedShift: Shift;
  isArchived: boolean;
}): ControllerConfirmDescriptor => {
  const formattedDate = formatDateDDMMYYYY(recordDate);
  const shiftLabel = formatBackupShiftLabel(selectedShift);
  const actionLabel = isArchived ? 'Actualizar' : 'Guardar';

  return {
    title: `💾 ${actionLabel} Respaldo PDF`,
    message: isArchived
      ? `Ya existe un respaldo para ${shiftLabel} del ${formattedDate}.\n\n¿Desea sobrescribirlo con los datos actuales?`
      : `¿Desea guardar esta entrega de turno como archivo PDF?\n\nFecha: ${formattedDate}\nTurno: ${shiftLabel}`,
    confirmText: actionLabel,
    cancelText: 'Cancelar',
    variant: isArchived ? 'warning' : 'info',
  };
};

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

export const runExportHandoffPdfAction = async (
  input: ExportAction & { selectedShift: Shift; currentModule: string }
) => {
  const { selectedShift, currentModule, isCurrent, notifications } = input;
  const prepared = await prepareExport(input);
  if (!prepared || !isCurrent()) return;
  const outcome = await prepared.actions.executeExportHandoffPdf({
    record: prepared.record,
    canPrint: prepared.canPrint,
    selectedShift,
  });
  if (!isCurrent()) return;
  recordOperationalOutcome('export', 'export_handoff_pdf', outcome, {
    date: prepared.record.date,
    context: { shift: selectedShift, module: currentModule },
    allowSuccess: true,
  });
  if (outcome.status === 'success') {
    return;
  }

  const notice = presentBackupExportOutcome(outcome, {
    successTitle: 'PDF generado',
    partialTitle: 'Impresión abierta con observaciones',
    failedTitle: 'Error al abrir la impresión',
    fallbackErrorMessage: 'Error al abrir la impresión. Por favor intente nuevamente.',
  });
  dispatchExportManagerNotice(notice, notifications);
};

export const runBackupCensusExcelAction = async (
  input: ExportAction & {
    selectedYear: number;
    selectedMonth: number;
    selectedDay: number;
    setIsArchived: (value: boolean) => void;
  }
) => {
  const { selectedYear, selectedMonth, selectedDay, isCurrent, notifications, setIsArchived } =
    input;
  const prepared = await prepareExport(input);
  if (!prepared || !isCurrent()) return;
  const currentDateString = input.prepareContext.expectedDate;
  const outcome = await prepared.actions.executeBackupCensusExcel({
    isCurrent: prepared.canPrint,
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
  if (!prepared.canPrint()) return;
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

export const runBackupHandoffPdfAction = async (
  input: ExportAction & {
    selectedShift: Shift;
    isArchived: boolean;
    print: boolean;
    confirm: (descriptor: ControllerConfirmDescriptor) => Promise<boolean>;
    setIsBackingUp: (value: boolean) => void;
    setIsArchived: (value: boolean) => void;
  }
) => {
  const {
    isCurrent,
    prepareContext,
    selectedShift,
    isArchived,
    print,
    confirm,
    setIsBackingUp,
    setIsArchived,
    notifications,
  } = input;
  const exportRecord = prepareContext.readRecord();
  if (!exportRecord) return;

  if (!print) {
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
    const prepared = await prepareExport(input);
    if (!prepared || !isCurrent()) return;
    const outcome = await prepared.actions.executeBackupHandoffPdf({
      record: prepared.record,
      print,
      canPrint: prepared.canPrint,
      selectedShift,
    });
    if (!isCurrent()) return;
    recordOperationalOutcome('backup', 'backup_handoff_pdf', outcome, {
      date: prepared.record.date,
      context: { shift: selectedShift },
      allowSuccess: true,
    });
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
