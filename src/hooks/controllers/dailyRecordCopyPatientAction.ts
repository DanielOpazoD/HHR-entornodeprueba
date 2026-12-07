import {
  buildCopyPatientNotifications,
  hasCriticalLegacyRepairSignal,
} from '@/hooks/controllers/persistenceFeedbackController';
import { createScopedLogger } from '@/services/utils/loggerScope';

export type CopyPatientToDateResultLike = {
  sourceDate: string;
  targetDate: string;
  sourceBedId: string;
  targetBedId: string;
  outcome: 'clean' | 'repaired';
  sourceCompatibilityIntensity:
    'none' | 'normalized_only' | 'legacy_staff_promoted' | 'legacy_schema_bridge';
  sourceMigrationRulesApplied: string[];
};

const dailyRecordCopyLogger = createScopedLogger('useDailyRecordCopyActions');

export const runCopyPatientToDateAction = async ({
  sourceDate,
  bedId,
  targetDate,
  targetBedId,
  dailyRecord,
  refresh,
  warning,
}: {
  sourceDate: string;
  bedId: string;
  targetDate: string;
  targetBedId?: string;
  dailyRecord: {
    copyPatientToDateDetailed: (
      sourceDate: string,
      sourceBedId: string,
      targetDate: string,
      targetBedId: string
    ) => Promise<CopyPatientToDateResultLike>;
  };
  refresh: () => void | Promise<void>;
  warning: (title: string, message?: string) => void;
}): Promise<void> => {
  try {
    const copyResult = await dailyRecord.copyPatientToDateDetailed(
      sourceDate,
      bedId,
      targetDate,
      targetBedId || bedId
    );
    const notifications = buildCopyPatientNotifications({
      outcome: copyResult.outcome,
      hasCriticalLegacyRepair: hasCriticalLegacyRepairSignal(copyResult),
    });
    for (const notification of notifications) {
      warning(notification.title, notification.message);
    }
    await refresh();
  } catch (error) {
    dailyRecordCopyLogger.error('Failed to copy patient to date', error);
    throw error;
  }
};
