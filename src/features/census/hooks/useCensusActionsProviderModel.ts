import { useCallback, useMemo, type RefObject } from 'react';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { StabilityRules } from '@/hooks/useStabilityRules';
import { useLatestRef } from '@/hooks/useLatestRef';
import { useDailyRecordRecordReader, useDailyRecordStability } from '@/context/DailyRecordContext';
import { useDailyRecordBedActions } from '@/context/useDailyRecordScopedActions';
import { useCensusMovementActions } from '@/features/census/context/CensusMovementActionsContext';
import { useConfirmDialog, useNotification } from '@/context/UIContext';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';
import type { CensusActionNotification } from '@/features/census/controllers/censusActionNotificationController';
import type {
  DischargeRuntimeActions,
  MoveOrCopyRuntimeActions,
  TransferRuntimeActions,
} from '@/features/census/domain/movements/contracts';
import type {
  RowActionRuntimeActions,
  RowActionRuntimeConfirm,
} from '@/features/census/types/censusRowActionRuntimeTypes';
import type { ActionState, DischargeState, TransferState } from '@/domain/censusActionContracts';
import { useCensusDischargeCommand } from '@/features/census/hooks/useCensusDischargeCommand';
import { useCensusMoveOrCopyCommand } from '@/features/census/hooks/useCensusMoveOrCopyCommand';
import { useCensusRowActionCommand } from '@/features/census/hooks/useCensusRowActionCommand';
import { useCensusTransferCommand } from '@/features/census/hooks/useCensusTransferCommand';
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

interface UseCensusActionRuntimeRefsParams {
  actionState: ActionState;
  dischargeState: DischargeState;
  transferState: TransferState;
  record?: DailyRecord | null;
  readRecord?: () => DailyRecord | null;
  stabilityRules: StabilityRules;
  clearPatient: RowActionRuntimeActions['clearPatient'];
  moveOrCopyPatient: MoveOrCopyRuntimeActions['moveOrCopyPatient'];
  addDischarge: DischargeRuntimeActions['addDischarge'];
  updateDischarge: DischargeRuntimeActions['updateDischarge'];
  addTransfer: TransferRuntimeActions['addTransfer'];
  updateTransfer: TransferRuntimeActions['updateTransfer'];
  addCMA: RowActionRuntimeActions['addCMA'];
  copyPatientToDate: MoveOrCopyRuntimeActions['copyPatientToDate'];
  confirm: RowActionRuntimeConfirm;
  notifyError: (title: string, message?: string) => void;
}

const projectRef = <K extends keyof UseCensusActionRuntimeRefsParams>(
  snapshotRef: RefObject<UseCensusActionRuntimeRefsParams>,
  key: K
): RefObject<UseCensusActionRuntimeRefsParams[K]> => ({
  get current() {
    return snapshotRef.current[key];
  },
});

export interface CensusActionRuntimeRefs {
  actionStateRef: RefObject<ActionState>;
  dischargeStateRef: RefObject<DischargeState>;
  transferStateRef: RefObject<TransferState>;
  recordRef: RefObject<DailyRecord | null>;
  stabilityRulesRef: RefObject<StabilityRules>;
  clearPatientRef: RefObject<RowActionRuntimeActions['clearPatient']>;
  moveOrCopyPatientRef: RefObject<MoveOrCopyRuntimeActions['moveOrCopyPatient']>;
  addDischargeRef: RefObject<DischargeRuntimeActions['addDischarge']>;
  updateDischargeRef: RefObject<DischargeRuntimeActions['updateDischarge']>;
  addTransferRef: RefObject<TransferRuntimeActions['addTransfer']>;
  updateTransferRef: RefObject<TransferRuntimeActions['updateTransfer']>;
  addCmaRef: RefObject<RowActionRuntimeActions['addCMA']>;
  copyPatientToDateRef: RefObject<MoveOrCopyRuntimeActions['copyPatientToDate']>;
  confirmRef: RefObject<RowActionRuntimeConfirm>;
  notifyErrorRef: RefObject<(title: string, message?: string) => void>;
}

/** Keeps all latest census action dependencies behind a single ref instead of 15 separate hooks. */
export const useCensusActionRuntimeRefs = (
  params: UseCensusActionRuntimeRefsParams
): CensusActionRuntimeRefs => {
  const snapshotRef = useLatestRef(params);
  return useMemo(
    () => ({
      actionStateRef: projectRef(snapshotRef, 'actionState'),
      dischargeStateRef: projectRef(snapshotRef, 'dischargeState'),
      transferStateRef: projectRef(snapshotRef, 'transferState'),
      recordRef: {
        get current() {
          return snapshotRef.current.readRecord
            ? snapshotRef.current.readRecord()
            : (snapshotRef.current.record ?? null);
        },
      },
      stabilityRulesRef: projectRef(snapshotRef, 'stabilityRules'),
      clearPatientRef: projectRef(snapshotRef, 'clearPatient'),
      moveOrCopyPatientRef: projectRef(snapshotRef, 'moveOrCopyPatient'),
      addDischargeRef: projectRef(snapshotRef, 'addDischarge'),
      updateDischargeRef: projectRef(snapshotRef, 'updateDischarge'),
      addTransferRef: projectRef(snapshotRef, 'addTransfer'),
      updateTransferRef: projectRef(snapshotRef, 'updateTransfer'),
      addCmaRef: projectRef(snapshotRef, 'addCMA'),
      copyPatientToDateRef: projectRef(snapshotRef, 'copyPatientToDate'),
      confirmRef: projectRef(snapshotRef, 'confirm'),
      notifyErrorRef: projectRef(snapshotRef, 'notifyError'),
    }),
    [snapshotRef]
  );
};

interface UseCensusActionCommandsControllerParams
  extends
    CensusActionRuntimeRefs,
    Pick<
      CensusActionStateContextType,
      'setActionState' | 'setDischargeState' | 'setTransferState'
    > {
  getCurrentTime: () => string;
}

export const useCensusActionCommandsController = (
  params: UseCensusActionCommandsControllerParams
): Omit<CensusActionCommandsContextType, 'handleEditDischarge' | 'handleEditTransfer'> => {
  const { notifyErrorRef } = params;
  const notifyError = useCallback(
    ({ title, message }: CensusActionNotification) => {
      notifyErrorRef.current(title, message);
    },
    [notifyErrorRef]
  );

  const commands = { ...params, notifyError };
  const handleRowAction = useCensusRowActionCommand(commands);
  const executeMoveOrCopy = useCensusMoveOrCopyCommand(commands);
  const executeDischarge = useCensusDischargeCommand(commands);
  const executeTransfer = useCensusTransferCommand(commands);

  return useMemo(
    () => ({
      executeMoveOrCopy,
      executeDischarge,
      executeTransfer,
      handleRowAction,
    }),
    [executeDischarge, executeMoveOrCopy, executeTransfer, handleRowAction]
  );
};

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
