import type { DailyRecord } from '@/types/domain/dailyRecord';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import type { matchesTaskClaim } from '@/services/storage/sync/syncQueueTaskFactory';
import type {
  SyncQueueStorePort,
  SyncQueueLeaseClaim,
  DirectDailyRecordAckInput,
  DirectDailyRecordAckResult,
} from '@/services/storage/sync/syncQueuePorts';
import { hasSameComparableValue } from '@/services/repositories/conflictResolutionUtils';
import { isNursingHandoffPath } from './nursingHandoffTasks';
import { clearSyncTaskRuntimeState } from './syncQueueTaskFactory';
import { stripStaleOccupantPaths, type StrippedOccupantWork } from './dayTaskReplayGuard';
import { recordSyncQueueStaleOccupantDiscardedTelemetry } from './syncQueueTelemetryController';
import { dispatchSyncStaleOccupantDiscarded } from '@/shared/storage/syncStaleOccupantEvent';

import {
  REUSABLE_TASK_STATES,
  listDailyRecordProjectionHolders,
  matchesOwner,
} from '@/services/storage/sync/dexieSyncQueueQuarantine';

interface AckRuntime {
  db: typeof hospitalDB;
  matchesClaim: typeof matchesTaskClaim;
  pending: typeof listDailyRecordProjectionHolders;
}

class SyncQueueAckError extends Error {
  constructor(
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'SyncQueueAckError';
  }
}

export const completeDirectDailyRecord = async ({
  sentRecord,
  confirmedRecord,
  mutationId,
  ownerKey,
}: DirectDailyRecordAckInput): Promise<DirectDailyRecordAckResult> => {
  if (!mutationId.trim() || sentRecord.date !== confirmedRecord.date) {
    throw new SyncQueueAckError('sync_ack_invalid_record', 'Invalid direct ACK identity.');
  }
  return hospitalDB.transaction('rw', hospitalDB.dailyRecords, hospitalDB.syncQueue, async () => {
    const unresolved = await listDailyRecordProjectionHolders(sentRecord.date);
    const matching = unresolved.filter(
      task =>
        task.type === 'UPDATE_DAILY_RECORD' &&
        matchesOwner(ownerKey, task.ownerKey) &&
        task.status === 'PENDING' &&
        task.syncContract?.mutationId === mutationId
    );
    if (matching.length > 1) {
      throw new SyncQueueAckError('sync_ack_projection_conflict', 'Ambiguous direct ACK.');
    }
    const [candidate] = matching;
    const eligible =
      candidate &&
      !candidate.syncContract?.mutationIds?.some(id => id !== mutationId) &&
      hasSameComparableValue(candidate.payload, sentRecord)
        ? candidate
        : undefined;
    const local = await hospitalDB.dailyRecords.get(sentRecord.date);
    if (!local) {
      throw new SyncQueueAckError('sync_ack_missing_projection', 'Missing local projection.');
    }
    const remaining = unresolved.filter(task => !eligible || task.id !== eligible.id);
    if (remaining.length) {
      if (eligible?.id) await hospitalDB.syncQueue.delete(eligible.id);
      const releasedHold = Boolean(
        candidate?.id && !eligible && candidate.preOutboxHoldState === 'AWAITING_REMOTE_ACK'
      );
      if (releasedHold && candidate?.id) {
        await hospitalDB.syncQueue.update(candidate.id, {
          nextAttemptAt: 0,
          preOutboxHoldState: undefined,
          preOutboxHoldOwner: undefined,
          preOutboxHoldUntil: undefined,
          preOutboxHoldReason: undefined,
          preOutboxHoldHeartbeatAt: undefined,
        });
      }
      return { status: 'retained', record: local, releasedHold };
    }
    if (!eligible) {
      if (!hasSameComparableValue(local, confirmedRecord)) {
        throw new SyncQueueAckError('sync_ack_projection_conflict', 'Stale direct ACK.');
      }
      return { status: 'adopted', record: local };
    }
    if (
      !hasSameComparableValue(local, sentRecord) &&
      !hasSameComparableValue(local, confirmedRecord)
    ) {
      throw new SyncQueueAckError(
        'sync_ack_projection_conflict',
        'Direct ACK projection conflict.'
      );
    }
    await hospitalDB.dailyRecords.put(confirmedRecord);
    if (eligible.id) await hospitalDB.syncQueue.delete(eligible.id);
    return { status: 'adopted', record: confirmedRecord };
  });
};

export const completeClaimedSyncTask = (
  { db, matchesClaim, pending }: AckRuntime,
  taskId: number,
  claim: SyncQueueLeaseClaim,
  authoritativeRecord?: DailyRecord
): Promise<{ deleted: boolean; adopted: boolean }> =>
  db.transaction('rw', db.syncQueue, db.dailyRecords, async () => {
    const task = await db.syncQueue.get(taskId);
    if (!matchesClaim(task, claim)) return { deleted: false, adopted: false };
    let adopted = false;
    if (authoritativeRecord) {
      const payload = task.payload as Partial<DailyRecord> | undefined;
      const dayKey = `daily:${authoritativeRecord.date}`;
      if (
        task.type !== 'UPDATE_DAILY_RECORD' ||
        task.key !== dayKey ||
        payload?.date !== authoritativeRecord.date
      )
        throw new SyncQueueAckError('sync_ack_invalid_record', 'Invalid ACK record.');
      const local = await db.dailyRecords.get(authoritativeRecord.date);
      const unresolved = (await pending(authoritativeRecord.date)).some(
        candidate => candidate.id !== taskId
      );
      if (unresolved) {
        if (!local)
          throw new SyncQueueAckError('sync_ack_missing_projection', 'Missing local projection.');
      } else {
        if (
          !task.nursingHandoffRecovery &&
          local &&
          local.lastUpdated !== payload.lastUpdated &&
          local.lastUpdated !== authoritativeRecord.lastUpdated &&
          // Releasing a later edit can leave its local timestamp (and pre-commit meta) on the
          // confirmed day's contents.
          !hasSameComparableValue(
            { ...local, lastUpdated: undefined, meta: undefined },
            { ...authoritativeRecord, lastUpdated: undefined, meta: undefined }
          )
        )
          throw new SyncQueueAckError('sync_ack_projection_conflict', 'ACK version conflict.');
        await db.dailyRecords.put(authoritativeRecord);
        adopted = true;
      }
    }
    const remaining = task.nursingHandoffRecovery
      ? (task.syncContract?.changedPaths?.filter(path => !isNursingHandoffPath(path)) ?? [])
      : [];
    if (remaining.length) {
      // Preserve the unrelated work and its original payload; this ACK confirms only nursing.
      await db.syncQueue.update(taskId, {
        ...clearSyncTaskRuntimeState(),
        status: 'FAILED',
        projectionReleased: true,
        nursingHandoffRecovery: undefined,
        syncContract: { ...task.syncContract, changedPaths: remaining },
        lastErrorCode: 'session_owner_logged_out',
        lastErrorCategory: 'authorization',
        lastErrorAction: 'review_owned_pending_changes',
        error: 'Sesión cerrada. Revisa los cambios pendientes con su usuario original.',
      });
    } else await db.syncQueue.delete(taskId);
    return { deleted: true, adopted };
  });

export const adoptAuthoritativeDailyRecordInOutbox: NonNullable<
  SyncQueueStorePort['adoptAuthoritativeDailyRecord']
> = async (authoritativeRecord, ownerKey, buildReplacement) => {
  const committedStrips: Array<{
    task: Parameters<typeof recordSyncQueueStaleOccupantDiscardedTelemetry>[0];
    stripped: StrippedOccupantWork;
  }> = [];
  const result = await hospitalDB.transaction(
    'rw',
    hospitalDB.dailyRecords,
    hospitalDB.syncQueue,
    async () => {
      const unresolvedTasks = (
        await listDailyRecordProjectionHolders(authoritativeRecord.date)
      ).filter(task => matchesOwner(ownerKey, task.ownerKey));
      const blocked = { status: 'blocked' as const };
      if (unresolvedTasks.length === 0) {
        await hospitalDB.dailyRecords.put(authoritativeRecord);
        return { status: 'adopted' as const, record: authoritativeRecord };
      }
      const [heldTask] = unresolvedTasks;
      if (unresolvedTasks.length !== 1 || !heldTask) return blocked;
      const localRecord = await hospitalDB.dailyRecords.get(authoritativeRecord.date);
      const pendingPayload = heldTask.payload as Partial<DailyRecord> | null | undefined;
      if (
        !REUSABLE_TASK_STATES.has(heldTask.status) ||
        !localRecord ||
        pendingPayload?.date !== localRecord.date ||
        pendingPayload.lastUpdated !== localRecord.lastUpdated
      ) {
        return blocked;
      }
      // The confirmed command emptied a bed or put another patient in it (ID-01, ID-05): edits
      // written for the patient who left are stripped and never rebased onto the new occupant.
      const stripped = stripStaleOccupantPaths(
        heldTask,
        pendingPayload as DailyRecord,
        authoritativeRecord
      );
      const pendingTask = stripped?.task ?? heldTask;
      const replacement =
        stripped && !pendingTask.syncContract?.changedPaths?.length
          ? { record: authoritativeRecord, task: null }
          : buildReplacement(localRecord, pendingTask);
      // A confirmed command may fully supersede quarantine, or strip obsolete edits for a bed that
      // was just cleared/discharged (ID-01/ID-05) while keeping residual edits quarantined.
      const keepStrippedConflict = Boolean(stripped && pendingTask.status === 'CONFLICT');
      if (
        !replacement ||
        !pendingTask.id ||
        (pendingTask.status !== 'PENDING' && replacement.task !== null && !keepStrippedConflict)
      )
        return blocked;
      await hospitalDB.dailyRecords.put(replacement.record);
      if (stripped) {
        committedStrips.push({ task: pendingTask, stripped });
      }
      if (replacement.task === null) {
        // Supersesión total: el comando confirmado ya cubre todo lo pendiente.
        // Reemplazarla re-declararía paths ya aplicados y mantendría viva la
        // propiedad del subárbol, bloqueando el siguiente comando cama–cuna.
        await hospitalDB.syncQueue.delete(pendingTask.id);
        return { status: 'adopted' as const, record: replacement.record };
      }
      const restoredConflict =
        pendingTask.conflictBeforeDirectWrite ??
        (keepStrippedConflict
          ? {
              error: pendingTask.error,
              lastErrorCode: pendingTask.lastErrorCode,
              lastErrorCategory: pendingTask.lastErrorCategory,
              lastErrorSeverity: pendingTask.lastErrorSeverity,
              lastErrorAction: pendingTask.lastErrorAction,
              lastErrorAt: pendingTask.lastErrorAt,
            }
          : undefined);
      await hospitalDB.syncQueue.put({
        ...pendingTask,
        ...replacement.task,
        ...(restoredConflict
          ? {
              ...restoredConflict,
              status: 'CONFLICT' as const,
              conflictBeforeDirectWrite: undefined,
            }
          : {}),
        id: pendingTask.id,
      });
      return { status: 'replaced' as const, record: replacement.record };
    }
  );
  const committedStrip = committedStrips[0];
  if (committedStrip && (result.status === 'adopted' || result.status === 'replaced')) {
    const { task, stripped } = committedStrip;
    recordSyncQueueStaleOccupantDiscardedTelemetry(task, {
      strippedPaths: stripped.strippedPaths,
      strippedBedIds: stripped.strippedBedIds,
      remainingPathsCount: stripped.task.syncContract?.changedPaths?.length ?? 0,
      phase: 'adopt',
    });
    dispatchSyncStaleOccupantDiscarded({
      date: authoritativeRecord.date,
      bedIds: stripped.strippedBedIds,
      strippedCount: stripped.strippedPaths.length,
      phase: 'adopt',
    });
  }
  return result;
};
