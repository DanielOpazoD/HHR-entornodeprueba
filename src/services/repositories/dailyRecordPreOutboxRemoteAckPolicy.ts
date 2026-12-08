import type { DailyRecord } from '@/types/domain/dailyRecord';
import {
  ackDailyRecordSyncTask,
  releaseDailyRecordPreOutboxHold,
  renewDailyRecordPreOutboxHold,
} from '@/services/storage/sync';
import type { SyncQueueEnqueueOptions } from '@/services/storage/sync/syncQueueEnqueuePolicy';
import type { SyncTaskContract } from '@/services/storage/syncQueueTypes';

const PRE_OUTBOX_DIRECT_WRITE_HOLD_MS = 5_000;
const PRE_OUTBOX_DIRECT_WRITE_HEARTBEAT_MS = 2_000;

export const buildPreOutboxRemoteAckOptions = (syncContract: {
  tabId?: string;
  clientId?: string;
}): Omit<SyncQueueEnqueueOptions, 'authoringSession'> => ({
  deferProcessing: true,
  holdForMs: PRE_OUTBOX_DIRECT_WRITE_HOLD_MS,
  preOutboxHoldOwner: syncContract.tabId || syncContract.clientId || 'unknown_direct_writer',
  preOutboxHoldReason: 'awaiting_remote_ack',
});

export const getPreOutboxRemoteAckLeaseMs = (): number => PRE_OUTBOX_DIRECT_WRITE_HOLD_MS;

export const getPreOutboxRemoteAckHeartbeatMs = (): number => PRE_OUTBOX_DIRECT_WRITE_HEARTBEAT_MS;

export const buildPreOutboxRemoteAckCallbacks = (
  record: DailyRecord,
  syncContract: SyncTaskContract
) => ({
  ackLocalAfterRemote: () => ackDailyRecordSyncTask(record, syncContract),
  releaseLocalPreOutboxHold: () =>
    releaseDailyRecordPreOutboxHold(record, syncContract).then(() => {}),
  preOutboxHoldRenewal: {
    renewLocalPreOutboxHold: () =>
      renewDailyRecordPreOutboxHold(record, syncContract, PRE_OUTBOX_DIRECT_WRITE_HOLD_MS).then(
        () => {}
      ),
    everyMs: PRE_OUTBOX_DIRECT_WRITE_HEARTBEAT_MS,
  },
});
