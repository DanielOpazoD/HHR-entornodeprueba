import { useMemo } from 'react';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { StabilityRules } from '@/hooks/useStabilityRules';
import { useDailyRecordRecord, useDailyRecordStability } from '@/context/DailyRecordContext';
import { useDailyRecordBedActions } from '@/context/useDailyRecordScopedActions';
import { useCensusMovementActions } from '@/features/census/context/CensusMovementActionsContext';
import { useConfirmDialog, useNotification } from '@/context/UIContext';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';
import { useCensusActionCommandsController } from '@/features/census/hooks/useCensusActionCommandsController';
import {
  useCensusActionRuntimeRefs,
  type UseCensusActionRuntimeRefsParams,
} from '@/features/census/hooks/useCensusActionRuntimeRefs';
import {
  useCensusActionStateStore,
  type CensusActionStateStore,
} from '@/features/census/hooks/useCensusActionStateStore';
import type {
  DischargeRuntimeActions,
  MoveOrCopyRuntimeActions,
  TransferRuntimeActions,
} from '@/features/census/domain/movements/contracts';
import type {
  RowActionRuntimeActions,
  RowActionRuntimeConfirm,
} from '@/features/census/types/censusRowActionRuntimeTypes';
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

interface CensusActionDependencies {
  record: DailyRecord | null;
  stabilityRules: StabilityRules;
  clearPatient: RowActionRuntimeActions['clearPatient'];
  moveOrCopyPatient: MoveOrCopyRuntimeActions['moveOrCopyPatient'];
  addDischarge: DischargeRuntimeActions['addDischarge'];
  updateDischarge: DischargeRuntimeActions['updateDischarge'];
  addTransfer: TransferRuntimeActions['addTransfer'];
  updateTransfer: TransferRuntimeActions['updateTransfer'];
  addCMA: RowActionRuntimeActions['addCMA'];
  copyPatientToDate: MoveOrCopyRuntimeActions['copyPatientToDate'];
  confirm: RowActionRuntimeConfirm['confirm'];
  notifyError: (title: string, message?: string) => void;
}

type CensusActionRuntimeRefState = Pick<
  CensusActionStateStore,
  'actionState' | 'dischargeState' | 'transferState'
>;

interface BuildCensusActionRuntimeRefsParams {
  state: CensusActionRuntimeRefState;
  dependencies: CensusActionDependencies;
}

export const buildCensusActionRuntimeRefsParams = ({
  state,
  dependencies,
}: BuildCensusActionRuntimeRefsParams): UseCensusActionRuntimeRefsParams => ({
  actionState: state.actionState,
  dischargeState: state.dischargeState,
  transferState: state.transferState,
  record: dependencies.record,
  stabilityRules: dependencies.stabilityRules,
  clearPatient: dependencies.clearPatient,
  moveOrCopyPatient: dependencies.moveOrCopyPatient,
  addDischarge: dependencies.addDischarge,
  updateDischarge: dependencies.updateDischarge,
  addTransfer: dependencies.addTransfer,
  updateTransfer: dependencies.updateTransfer,
  addCma: dependencies.addCMA,
  copyPatientToDate: dependencies.copyPatientToDate,
  confirm: dependencies.confirm,
  notifyError: dependencies.notifyError,
});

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
  const runtimeRefs = useCensusActionRuntimeRefs(
    buildCensusActionRuntimeRefsParams({
      state: stateStore,
      dependencies: {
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
      },
    })
  );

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
