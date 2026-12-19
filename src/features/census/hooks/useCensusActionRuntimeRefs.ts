import { useMemo, type RefObject } from 'react';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { StabilityRules } from '@/hooks/useStabilityRules';
import { useLatestRef } from '@/hooks/useLatestRef';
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
