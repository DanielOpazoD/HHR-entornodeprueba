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
  confirm: RowActionRuntimeConfirm;
  notifyError: (title: string, message?: string) => void;
}

export type CensusActionRuntimeRefs = ReturnType<typeof useCensusActionRuntimeRefs>;

export const useCensusActionRuntimeRefs = (params: UseCensusActionRuntimeRefsParams) => ({
  actionStateRef: useLatestRef(params.actionState),
  dischargeStateRef: useLatestRef(params.dischargeState),
  transferStateRef: useLatestRef(params.transferState),
  recordRef: useLatestRef(params.record),
  stabilityRulesRef: useLatestRef(params.stabilityRules),
  clearPatientRef: useLatestRef(params.clearPatient),
  moveOrCopyPatientRef: useLatestRef(params.moveOrCopyPatient),
  addDischargeRef: useLatestRef(params.addDischarge),
  updateDischargeRef: useLatestRef(params.updateDischarge),
  addTransferRef: useLatestRef(params.addTransfer),
  updateTransferRef: useLatestRef(params.updateTransfer),
  addCmaRef: useLatestRef(params.addCMA),
  copyPatientToDateRef: useLatestRef(params.copyPatientToDate),
  confirmRef: useLatestRef(params.confirm),
  notifyErrorRef: useLatestRef(params.notifyError),
});
