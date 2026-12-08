import type { DailyRecord } from '@/types/domain/dailyRecord';
import {
  buildExportCsvNotification,
  buildExportJsonNotification,
  buildExportJsonPartialNotification,
  buildImportFileErrorNotification,
} from '@/hooks/controllers/fileOperationsFeedbackController';
import { recordOperationalOutcome } from '@/services/observability/operationalTelemetryOutcomeRecorder';
import { recordOperationalTelemetry } from '@/services/observability/operationalTelemetryRecorder';
import { createScopedLogger } from '@/services/utils/loggerScope';

const logger = createScopedLogger('useFileOperations');

const loadExportService = () => import('@/services/exporters/exportService');
// The import and its feedback load together, so a completed import never lacks its notices.
const loadJsonImport = () =>
  Promise.all([
    import('@/application/backup-export/backupExportMaintenanceUseCases'),
    import('@/hooks/controllers/fileImportFeedbackController'),
  ]).then(([useCases, feedback]) => ({
    executeImportJsonBackup: useCases.executeImportJsonBackup,
    buildJsonImportNotifications: feedback.buildJsonImportNotifications,
  }));
const loadBackupExportOutcomePresenter = () =>
  import('@/hooks/controllers/backupExportOutcomeController').then(
    module => module.presentBackupExportOutcome
  );

export type DispatchFileOpNotification = (notification: {
  channel: 'success' | 'warning' | 'error';
  title: string;
  message?: string;
}) => void;

export const runExportJsonAction = async (
  dispatchNotification: DispatchFileOpNotification
): Promise<void> => {
  try {
    const exportService = await loadExportService();
    const outcome = await exportService.exportDataJSONWithResult();
    if (outcome.status === 'success') {
      dispatchNotification(buildExportJsonNotification('success'));
      return;
    }
    if (outcome.status === 'partial') {
      dispatchNotification(buildExportJsonPartialNotification(outcome.userSafeMessage));
      return;
    }
    dispatchNotification(buildExportJsonNotification('error'));
  } catch (error) {
    logger.error('JSON export failed', error);
    dispatchNotification(buildExportJsonNotification('error'));
  }
};

export const runExportCsvAction = async (
  record: DailyRecord | null,
  dispatchNotification: DispatchFileOpNotification
): Promise<void> => {
  try {
    const exportService = await loadExportService();
    const outcome = exportService.exportDataCSVWithResult(record);
    if (outcome.status === 'success') {
      dispatchNotification(buildExportCsvNotification('success'));
      return;
    }
    dispatchNotification(buildExportCsvNotification('error'));
  } catch (error) {
    logger.error('CSV export failed', error);
    dispatchNotification(buildExportCsvNotification('error'));
  }
};

export const runImportFileAction = async ({
  file,
  dispatchNotification,
  setError,
  onRefresh,
}: {
  file: File;
  dispatchNotification: DispatchFileOpNotification;
  setError: (error: string | null) => void;
  onRefresh: () => void;
}): Promise<void> => {
  setError(null);
  if (file.name.endsWith('.json')) {
    const { executeImportJsonBackup, buildJsonImportNotifications } = await loadJsonImport();
    const outcome = await executeImportJsonBackup(file);
    recordOperationalOutcome('backup', 'import_json_backup', outcome, {
      context: { fileName: file.name },
      allowSuccess: true,
    });
    if (outcome.status === 'success' || outcome.status === 'partial') {
      for (const notification of buildJsonImportNotifications(outcome.data)) {
        dispatchNotification(notification);
      }
      if (outcome.data.success) {
        onRefresh();
      }
    } else {
      const presentBackupExportOutcome = await loadBackupExportOutcomePresenter();
      const notice = presentBackupExportOutcome(outcome, {
        successTitle: 'Importación completada',
        partialTitle: 'Importación completada con observaciones',
        failedTitle: 'Error al importar',
        fallbackErrorMessage: 'No se pudo importar el archivo JSON.',
      });
      const message = notice.message ? `${notice.title}: ${notice.message}` : notice.title;
      setError(message);
      dispatchNotification({
        channel: notice.channel === 'info' ? 'warning' : notice.channel,
        title: notice.title,
        message: notice.message,
      });
    }
  } else {
    recordOperationalTelemetry({
      category: 'backup',
      status: 'degraded',
      runtimeState: 'recoverable',
      operation: 'import_json_backup',
      issues: ['Se intentó importar un formato no compatible.'],
      context: {
        reason: 'invalid_format',
        fileName: file.name,
        mimeType: file.type || 'unknown',
      },
    });
    const notification = buildImportFileErrorNotification('invalid_format');
    setError(notification.message ?? notification.title);
    dispatchNotification(notification);
  }
};
