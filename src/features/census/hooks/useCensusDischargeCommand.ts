import type { Dispatch, SetStateAction } from 'react';

import { closeDischargeModalState } from '@/features/census/controllers/censusModalStateController';
import { executeDischargeController } from '@/features/census/controllers/censusActionRuntimeController';
import {
  buildDischargeErrorNotification,
  getStaleReviewNotification,
  type CensusActionNotification,
} from '@/features/census/controllers/censusActionNotificationController';
import type { CensusActionRuntimeRefs } from '@/features/census/hooks/useCensusActionsProviderModel';
import { useCensusModalCommand } from '@/features/census/hooks/useSingleFlightAsyncCommand';
import type { DischargeExecutionInput } from '@/features/census/domain/movements/contracts';
import type { DischargeState } from '@/domain/censusActionContracts';
import { recordCriticalClinicalAction } from '@/services/observability/criticalClinicalActionRecorder';

interface UseCensusDischargeCommandParams extends Pick<
  CensusActionRuntimeRefs,
  'dischargeStateRef' | 'recordRef' | 'stabilityRulesRef' | 'addDischargeRef' | 'updateDischargeRef'
> {
  setDischargeState: Dispatch<SetStateAction<DischargeState>>;
  getCurrentTime: () => string;
  notifyError: (notification: CensusActionNotification) => void;
}

export const useCensusDischargeCommand = ({
  dischargeStateRef,
  recordRef,
  stabilityRulesRef,
  addDischargeRef,
  updateDischargeRef,
  setDischargeState,
  getCurrentTime,
  notifyError,
}: UseCensusDischargeCommandParams) =>
  useCensusModalCommand<DischargeExecutionInput>(async data => {
    const dischargeState = dischargeStateRef.current;
    const { bedId } = dischargeState;
    const record = recordRef.current;
    const staleReview = getStaleReviewNotification(dischargeState);
    if (staleReview) {
      notifyError(staleReview);
      setDischargeState(closeDischargeModalState);
      return;
    }
    const result = await executeDischargeController({
      dischargeState,
      data,
      stabilityRules: stabilityRulesRef.current,
      nowTime: getCurrentTime(),
      actions: {
        addDischarge: addDischargeRef.current,
        updateDischarge: updateDischargeRef.current,
      },
    });

    recordCriticalClinicalAction({
      category: 'daily_record',
      action: 'census_discharge_created',
      outcome: result.ok ? 'success' : 'failed',
      clinicalDate: record?.date,
      bedId: bedId ?? undefined,
      patientRut: bedId ? record?.beds?.[bedId]?.rut : undefined,
      context: result.ok ? undefined : { errorCode: result.error.code },
      issues: result.ok ? undefined : [result.error.message],
    });
    if (!result.ok) {
      notifyError(buildDischargeErrorNotification(result.error.code, result.error.message));
      return;
    }
    setDischargeState(closeDischargeModalState);
  });
