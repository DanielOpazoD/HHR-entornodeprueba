import { useMemo } from 'react';
import type { StabilityRules } from '@/hooks/useStabilityRules';
import { useDailyRecordRecord, useDailyRecordStability } from '@/context/DailyRecordContext';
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
  const record = useDailyRecordRecord();
  const stabilityRules = useDailyRecordStability() ?? DEFAULT_LOCKED_STABILITY;
  const { clearPatient, moveOrCopyPatient, copyPatientToDate } = useDailyRecordBedActions();
  const { addDischarge, updateDischarge, addTransfer, updateTransfer, addCMA } =
    useCensusMovementActions();
  const { confirm } = useConfirmDialog();
  const { error: notifyError } = useNotification();

  const stateStore = useCensusActionStateStore();
  const runtimeRefs = useCensusActionRuntimeRefs({
    actionState: stateStore.actionState,
    dischargeState: stateStore.dischargeState,
    transferState: stateStore.transferState,
    record,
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

  const { executeMoveOrCopy, executeDischarge, executeTransfer, handleRowAction } =
    useCensusActionCommandsController({
      ...runtimeRefs,
      setActionState: stateStore.setActionState,
      setDischargeState: stateStore.setDischargeState,
      setTransferState: stateStore.setTransferState,
      getCurrentTime,
    });

  const stateValue = useMemo<CensusActionStateContextType>(
    () => ({
      actionState: stateStore.actionState,
      setActionState: stateStore.setActionState,
      dischargeState: stateStore.dischargeState,
      setDischargeState: stateStore.setDischargeState,
      transferState: stateStore.transferState,
      setTransferState: stateStore.setTransferState,
    }),
    [
      stateStore.actionState,
      stateStore.dischargeState,
      stateStore.setActionState,
      stateStore.setDischargeState,
      stateStore.setTransferState,
      stateStore.transferState,
    ]
  );

  const commandsValue = useMemo<CensusActionCommandsContextType>(
    () => ({
      executeMoveOrCopy,
      executeDischarge,
      handleEditDischarge: stateStore.handleEditDischarge,
      executeTransfer,
      handleEditTransfer: stateStore.handleEditTransfer,
      handleRowAction,
    }),
    [
      executeDischarge,
      executeMoveOrCopy,
      executeTransfer,
      handleRowAction,
      stateStore.handleEditDischarge,
      stateStore.handleEditTransfer,
    ]
  );

  return { stateValue, commandsValue };
};
