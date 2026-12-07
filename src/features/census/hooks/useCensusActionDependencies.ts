import { useMemo } from 'react';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { StabilityRules } from '@/hooks/useStabilityRules';
import { useDailyRecordRecord, useDailyRecordStability } from '@/context/DailyRecordContext';
import { useDailyRecordBedActions } from '@/context/useDailyRecordScopedActions';
import { useCensusMovementActions } from '../context/CensusMovementActionsContext';
import { useConfirmDialog, useNotification } from '@/context/UIContext';
import type {
  DischargeRuntimeActions,
  MoveOrCopyRuntimeActions,
  TransferRuntimeActions,
} from '@/features/census/domain/movements/contracts';
import type {
  RowActionRuntimeActions,
  RowActionRuntimeConfirm,
} from '@/features/census/types/censusRowActionRuntimeTypes';

const DEFAULT_LOCKED_STABILITY: StabilityRules = {
  isDateLocked: true,
  isDayShiftLocked: true,
  isNightShiftLocked: true,
  canEditField: () => false,
  canPerformActions: false,
};

export interface CensusActionDependencies {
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

export const useCensusActionDependencies = (): CensusActionDependencies => {
  const record = useDailyRecordRecord();
  const stabilityRules = useDailyRecordStability() ?? DEFAULT_LOCKED_STABILITY;
  const { clearPatient, moveOrCopyPatient, copyPatientToDate } = useDailyRecordBedActions();
  const { addDischarge, updateDischarge, addTransfer, updateTransfer, addCMA } =
    useCensusMovementActions();
  const { confirm } = useConfirmDialog();
  const { error: notifyError } = useNotification();

  return useMemo(
    () => ({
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
    }),
    [
      addCMA,
      addDischarge,
      addTransfer,
      clearPatient,
      confirm,
      copyPatientToDate,
      moveOrCopyPatient,
      notifyError,
      record,
      stabilityRules,
      updateDischarge,
      updateTransfer,
    ]
  );
};
