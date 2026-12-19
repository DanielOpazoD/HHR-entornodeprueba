import { useMemo } from 'react';
import type { StabilityRules } from '@/hooks/useStabilityRules';
import { useDailyRecordRecordReader, useDailyRecordStability } from '@/context/DailyRecordContext';
import { useDailyRecordBedActions } from '@/context/useDailyRecordScopedActions';
import { useCensusMovementActions } from '@/features/census/context/CensusMovementActionsContext';
import { useConfirmDialog, useNotification } from '@/context/UIContext';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';
import { useCensusActionCommandsController } from '@/features/census/hooks/useCensusActionCommandsController';
import { useCensusActionRuntimeRefs } from './useCensusActionRuntimeRefs';
import { useCensusActionStateStore } from './useCensusActionStateStore';
import type {
  CensusActionCommandsContextType,
  CensusActionStateContextType,
} from '@/features/census/types/censusActionContextTypes';

const DEFAULT_LOCKED_STABILITY: StabilityRules = {
  isDateLocked: true,
  isDayShiftLocked: true,
  isNightShiftLocked: true,
  canEditField: () => false,
  canPerformActions: false,
};

export const getCurrentClockTimeHHMM = (dateProvider: () => Date = () => new Date()): string =>
  calendarStampInClinicalTimeZone(dateProvider()).hhmm;

interface UseCensusActionsProviderModelParams {
  getCurrentTime?: () => string;
}

interface UseCensusActionsProviderModelResult {
  stateValue: CensusActionStateContextType;
  commandsValue: CensusActionCommandsContextType;
}

export const useCensusActionsProviderModel = ({
  getCurrentTime = getCurrentClockTimeHHMM,
}: UseCensusActionsProviderModelParams = {}): UseCensusActionsProviderModelResult => {
  const readRecord = useDailyRecordRecordReader();
  const stabilityRules = useDailyRecordStability() ?? DEFAULT_LOCKED_STABILITY;
  const { clearPatient, moveOrCopyPatient, copyPatientToDate } = useDailyRecordBedActions();
  const { addDischarge, updateDischarge, addTransfer, updateTransfer, addCMA } =
    useCensusMovementActions();
  const { confirm } = useConfirmDialog();
  const { error: notifyError } = useNotification();

  const { stateValue, handleEditDischarge, handleEditTransfer } = useCensusActionStateStore();
  const runtimeRefs = useCensusActionRuntimeRefs({
    ...stateValue,
    readRecord,
    stabilityRules,
    clearPatient,
    moveOrCopyPatient,
    addDischarge,
    updateDischarge,
    addTransfer,
    updateTransfer,
    addCMA,
    copyPatientToDate,
    confirm,
    notifyError,
  });

  const commands = useCensusActionCommandsController({
    ...runtimeRefs,
    setActionState: stateValue.setActionState,
    setDischargeState: stateValue.setDischargeState,
    setTransferState: stateValue.setTransferState,
    getCurrentTime,
  });

  const commandsValue = useMemo<CensusActionCommandsContextType>(
    () => ({ ...commands, handleEditDischarge, handleEditTransfer }),
    [commands, handleEditDischarge, handleEditTransfer]
  );

  return { stateValue, commandsValue };
};
