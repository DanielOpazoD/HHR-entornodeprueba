import { toRecordTimestamp } from '@/services/repositories/contracts/dailyRecordConsistency';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import {
  buildHydratedRemoteClinicalFieldLocks,
  type HydratedRemoteClinicalFieldLocksByBedId,
} from '@/hooks/controllers/dailyRecordHydratedRemotePatchRiskController';

export interface DailyRecordRemoteConfirmationState {
  remoteHydratedNewerRecord: boolean;
  clinicalFieldLocksByBedId: HydratedRemoteClinicalFieldLocksByBedId;
  lastConfirmedRecord?: DailyRecord | null;
}

export interface DailyRecordRemoteConfirmationParams {
  source?: 'query' | 'subscription' | 'manual_refresh' | 'write';
  remoteHydratedNewerRecord?: boolean;
  previousRecord?: DailyRecord | null;
  confirmedRecord?: DailyRecord | null;
}

export const applyDailyRecordRemoteConfirmation = (
  state: DailyRecordRemoteConfirmationState,
  params: DailyRecordRemoteConfirmationParams
): void => {
  const previousRecord = state.lastConfirmedRecord ?? params.previousRecord;
  const didConfirmNewerRecord =
    previousRecord &&
    params.confirmedRecord &&
    toRecordTimestamp(params.confirmedRecord.lastUpdated) >
      toRecordTimestamp(previousRecord.lastUpdated);
  const shouldBuildLocks =
    params.source !== 'write' &&
    (params.remoteHydratedNewerRecord === true || didConfirmNewerRecord === true);

  state.remoteHydratedNewerRecord = shouldBuildLocks || state.remoteHydratedNewerRecord;
  if (shouldBuildLocks) {
    state.clinicalFieldLocksByBedId = buildHydratedRemoteClinicalFieldLocks({
      previousRecord,
      hydratedRecord: params.confirmedRecord,
    });
  }
  if (params.confirmedRecord) {
    state.lastConfirmedRecord = params.confirmedRecord;
  }
};
