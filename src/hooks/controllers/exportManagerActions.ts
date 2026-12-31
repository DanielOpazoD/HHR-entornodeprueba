import { prepareRecordExport } from './exportReadinessController';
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

export const runExportHandoffPdfAction = async (
  input: ExportAction & { selectedShift: Shift; currentModule: string }
) => {
  const { selectedShift, currentModule, isCurrent, prepareContext, notifications } = input;
  const prepared = await prepareRecordExport(prepareContext);
  if (!prepared?.record || !isCurrent()) return;
  const actions = await loadBackupArchiveUseCases();
  if (!isCurrent()) return;
  const outcome = await actions.executeExportHandoffPdf({
    record: prepared.record,
    canPrint: () => isCurrent() && prepared.canPrint(),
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

export const runPrepareCensusEmailAction = async (
  input: Pick<ExportAction, 'isCurrent' | 'prepareContext'>
): Promise<boolean> => {
  const prepared = await prepareRecordExport(input.prepareContext);
  return Boolean(prepared?.record && input.isCurrent());
};
