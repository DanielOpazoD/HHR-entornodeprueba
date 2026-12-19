import { isCensusSyncProtected, SYNC_READ_ONLY_MESSAGE } from '@/hooks/useCensusSyncProtection';
import { useCallback, useRef } from 'react';
import { sessionEpochGuard } from '@/services/session/sessionStorageTransition';
import { useNotification } from '@/context/UIContext';
import { useRepositories } from '@/context/RepositoryContext';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { getUserFriendlyErrorMessage } from '@/services/utils/errorService';
import { hasCriticalLegacyRepairSignal } from '@/hooks/controllers/persistenceFeedbackController';
import {
  buildCreateDayNotifications,
  resolveCreateDayFailureNotice,
} from '@/hooks/controllers/persistenceFeedbackController';
import { executeInitializeDailyRecord } from '@/application/daily-record/initializeDailyRecordUseCase';
import { useAuditContext } from '@/context/AuditContext';
import {
  buildCopyUnlockDescription,
  resolveCreateDayCopyAvailability,
} from '@/hooks/controllers/createDayCopyAvailabilityController';
import { recordOperationalOutcome } from '@/services/observability/operationalTelemetryOutcomeRecorder';
import { recordOperationalTelemetry } from '@/services/observability/operationalTelemetryRecorder';
import { extractOperationalErrorName } from '@/services/observability/operationalError';
import { executeDeleteDailyRecord } from '@/application/daily-record/commands/deleteDailyRecordCommand';
import { getCurrentUserEmail } from '@/services/admin/utils/auditUtils';

interface UsePersistenceProps {
  currentDateString: string;
  setRecord: (record: DailyRecord | null) => void;
}

/**
 * Hook to manage day lifecycle and persistence operations.
 * Extracts "Create", "Delete", and "Demo" logic from useDailyRecord.
 */
export const usePersistence = ({ currentDateString, setRecord }: UsePersistenceProps) => {
  const { success, warning, error: notifyError } = useNotification();
  const { dailyRecord } = useRepositories();
  const { logDailyRecordCreated } = useAuditContext();
  const isCreatingDayRef = useRef(false);
  const isResettingDayRef = useRef(false);

  /**
   * Creates the current date as a copy of `sourceDate`, the only way the empty day offers.
   */
  const createDay = useCallback(
    async (sourceDate: string) => {
      if (isCreatingDayRef.current) return false;
      if (isCensusSyncProtected()) {
        warning('Censo en actualización', SYNC_READ_ONLY_MESSAGE);
        return false;
      }
      const isCurrentSession = sessionEpochGuard();
      isCreatingDayRef.current = true;
      try {
        if (resolveCreateDayCopyAvailability(currentDateString, new Date()).isCopyLocked) {
          recordOperationalTelemetry({
            category: 'create_day',
            status: 'degraded',
            operation: 'copy_day_locked_by_schedule',
            date: currentDateString,
            issues: ['La copia del día previo aún no está habilitada por horario.'],
            context: { targetDate: currentDateString },
          });
          warning(
            'Copia con observaciones',
            `La copia del día previo aún no está disponible. ${buildCopyUnlockDescription(currentDateString, new Date())}`
          );
          return false;
        }

        const copySourceMeta = await dailyRecord.getForDateWithMeta(sourceDate, true);
        if (!isCurrentSession()) return false;
        if (!copySourceMeta.record) {
          warning(
            'No se encontró registro anterior',
            'No hay datos del día seleccionado para copiar.'
          );
          return false;
        }

        const initOutcome = await executeInitializeDailyRecord({
          date: currentDateString,
          copyFromDate: sourceDate,
          repository: dailyRecord,
        });
        if (!isCurrentSession()) return false;
        const initResult = initOutcome.data?.initialization;
        const newRecord = initOutcome.data?.record;
        if (!initResult || !newRecord) {
          const failureNotice = resolveCreateDayFailureNotice(initOutcome.issues);
          recordOperationalTelemetry({
            category: 'create_day',
            status: 'failed',
            operation: 'initialize_daily_record',
            date: currentDateString,
            issues: [failureNotice.message || failureNotice.title],
            context: { sourceDate, reason: initOutcome.reason },
          });
          notifyError(failureNotice.title, failureNotice.message);
          return false;
        }
        recordOperationalOutcome('create_day', 'initialize_daily_record', initOutcome, {
          date: currentDateString,
          context: { sourceDate },
          allowSuccess: true,
        });
        setRecord(newRecord);

        const notifications = buildCreateDayNotifications({
          sourceDate,
          outcome: initResult.outcome,
          hasCriticalLegacyRepair:
            hasCriticalLegacyRepairSignal(copySourceMeta) ||
            hasCriticalLegacyRepairSignal(initResult),
        });
        for (const notification of notifications) {
          if (notification.channel === 'success') {
            success(notification.title, notification.message);
          } else {
            warning(notification.title, notification.message);
          }
        }

        logDailyRecordCreated(currentDateString, sourceDate);
        return true;
      } catch (error) {
        if (!isCurrentSession()) return false;
        const errorName = extractOperationalErrorName(error);
        recordOperationalTelemetry({
          category: 'create_day',
          status: 'failed',
          operation: 'initialize_daily_record',
          date: currentDateString,
          issues: [getUserFriendlyErrorMessage(error)],
          context: { sourceDate, ...(errorName ? { errorName } : {}) },
        });
        notifyError('No se pudo crear el día', getUserFriendlyErrorMessage(error));
        return false;
      } finally {
        isCreatingDayRef.current = false;
      }
    },
    [
      currentDateString,
      warning,
      success,
      notifyError,
      setRecord,
      dailyRecord,
      logDailyRecordCreated,
    ]
  );

  /**
   * Deletes the current day's record.
   */
  const resetDay = useCallback(async () => {
    if (isResettingDayRef.current) return;
    if (isCensusSyncProtected()) {
      warning('Censo en actualización', SYNC_READ_ONLY_MESSAGE);
      return;
    }
    const isCurrentSession = sessionEpochGuard();
    isResettingDayRef.current = true;
    try {
      // Fail closed: audit-first via the delete use-case. If the audit cannot be written, the record is
      // NOT deleted — a daily record is never removed without a guaranteed audit trail (Ley 20.584).
      const outcome = await executeDeleteDailyRecord({
        date: currentDateString,
        deletedBy: getCurrentUserEmail(),
        deleteRecord: date => dailyRecord.delete(date),
      });
      if (!isCurrentSession()) return;
      if (outcome.status === 'failed') {
        // The outcome is 'failed' for both an audit-write failure (abort) and a delete failure, so the
        // message stays generic rather than attributing every case to auditing.
        notifyError('No se pudo eliminar', 'No se eliminó el registro del día.');
        return;
      }
      recordOperationalTelemetry(
        {
          category: 'create_day',
          status: 'success',
          operation: 'delete_daily_record',
          date: currentDateString,
        },
        { allowSuccess: true }
      );
      setRecord(null);
      success('Registro eliminado', 'El registro del día ha sido eliminado.');
    } finally {
      isResettingDayRef.current = false;
    }
  }, [currentDateString, setRecord, success, notifyError, dailyRecord, warning]);

  return {
    createDay,
    resetDay,
  };
};
