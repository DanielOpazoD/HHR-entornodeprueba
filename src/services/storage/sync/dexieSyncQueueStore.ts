import Dexie from 'dexie';
import { isFunctionsReloadRequired } from '@/services/firebase-runtime/functionsModuleLoader';
import { loadDailyRecordOutbox } from './dailyRecordOutboxLoader';
import type {
  SyncQueueLeaseClaim,
  SyncQueueStorePort,
  SyncQueueTelemetryRow,
} from '@/services/storage/sync/syncQueuePorts';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { dispatchDailyRecordStoreChanged } from '@/services/storage/indexeddb/indexedDbRecordEvents';
import { localPersistence } from '@/services/storage/localpersistence/localPersistenceService';
import { recordOperationalErrorTelemetry } from '@/services/observability/operationalTelemetryOutcomeRecorder';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { SyncTask } from '@/services/storage/syncQueueTypes';
import {
  matchesTaskClaim,
  sessionClosedTaskState,
} from '@/services/storage/sync/syncQueueTaskFactory';
import {
  isAuthoringSessionCurrent,
  type AuthoringSession,
} from '@/services/session/authoringSession';
import { mirrorLocalRecordOverride } from '@/shared/runtime/localRuntimeOverrides';
import {
  getValueAtPath,
  hasSameComparableValue,
} from '@/services/repositories/conflictResolutionUtils';
import {
  discardQuarantinedTask,
  findReusableSyncTask,
  listDailyRecordProjectionHolders,
  matchesOwner,
  releaseClosedWindowRefusals,
  requeueQuarantinedTask,
} from '@/services/storage/sync/dexieSyncQueueQuarantine';

export { loadDailyRecordOutbox } from './dailyRecordOutboxLoader';

const loadAuthorityAck = () => import('./dexieSyncQueueAuthorityAck');

/**
 * The session changed before this write landed. Its author keeps it as logout keeps their other
 * unsent work, for review when they return; the next person's day and queue never take it.
 */
const retainForAuthor = async (task: SyncTask, { ownerKey }: AuthoringSession) => {
  await hospitalDB.syncQueue.add({
    ...task,
    ...sessionClosedTaskState(),
    ownerKey: ownerKey ?? `unattributed:${task.opId}`,
    projectionReleased: true,
  });
  return 'retained_for_owner' as const;
};

const LIVE_STATUSES = Object.keys({
  PENDING: true,
  PROCESSING: true,
  FAILED: true,
  CONFLICT: true,
} satisfies Record<Exclude<SyncTask['status'], 'RETIRED'>, true>).sort();

const isReadyForClaim = (task: SyncTask, now: number): boolean => {
  // A released day write no longer has its edits on the stored day: it never publishes as is,
  // even if a tab from an older version requeued it.
  if (
    (task.projectionReleased && !task.nursingHandoffRecovery) ||
    (task.preOutboxHoldUntil || 0) > now
  ) {
    return false;
  }

  if (
    (task.nextAttemptAt || 0) > now &&
    (task.lastErrorAction !== 'reload_functions' || isFunctionsReloadRequired())
  ) {
    return false;
  }

  if (task.status === 'PENDING') {
    return true;
  }

  return task.status === 'PROCESSING' && Boolean(task.leaseUntil && task.leaseUntil <= now);
};

const matchesMutation = (task: SyncTask, mutationId?: string): boolean =>
  !mutationId || task.syncContract?.mutationId === mutationId;

/** Key-scoped lookups retain the owner, mutation and state fences inside one transaction. */
const withPendingTask = (
  type: SyncTask['type'],
  key: string,
  ownerKey: string | null | undefined,
  mutationId: string | undefined,
  operation: (task: SyncTask & { id: number }) => Promise<boolean>,
  accept: (task: SyncTask) => boolean = () => true
): Promise<boolean> =>
  hospitalDB.transaction('rw', hospitalDB.syncQueue, async () => {
    const task = (await hospitalDB.syncQueue.where('key').equals(key).toArray()).find(
      candidate =>
        candidate.type === type &&
        matchesOwner(ownerKey, candidate.ownerKey) &&
        candidate.status === 'PENDING' &&
        matchesMutation(candidate, mutationId) &&
        accept(candidate)
    );
    return task?.id ? operation({ ...task, id: task.id }) : false;
  });

const mirrorTransactionalDailyRecordWrite = (record: DailyRecord): void => {
  try {
    mirrorLocalRecordOverride(record, value => localPersistence.records.save(value));
  } catch (error) {
    recordOperationalErrorTelemetry('indexeddb', 'sync_outbox_record_mirror_failed', error, {
      code: 'sync_outbox_record_mirror_failed',
      message: 'La transacción quedó guardada, pero falló su espejo local de pruebas.',
      severity: 'warning',
      userSafeMessage: 'La transacción principal quedó guardada.',
      context: { date: record.date },
    });
  }

  dispatchDailyRecordStoreChanged({ operation: 'save', dates: [record.date] });
};

export const createDexieSyncQueueStore = (): SyncQueueStorePort => ({
  async completeDirectDailyRecord(input) {
    const { completeDirectDailyRecord } = await loadAuthorityAck();
    const result = await completeDirectDailyRecord(input);
    if (result.status === 'adopted') mirrorTransactionalDailyRecordWrite(result.record);
    return result;
  },
  withEnqueueTransaction: operation =>
    hospitalDB.transaction('rw', hospitalDB.syncQueue, async () => operation()),
  countActive(ownerKey) {
    const queue = hospitalDB.syncQueue;
    return hospitalDB.transaction('r', queue, async () => {
      const states = ['PENDING', 'PROCESSING'] as const;
      const totals = await Promise.all(
        states.map(state => queue.where('status').equals(state).count())
      );
      const total = totals.reduce((sum, count) => sum + count, 0);
      if (total === 0) return 0;
      // Older ownerless tasks have no compound index entry. Subtract foreign owners
      // from the state totals so both missing and empty owner keys remain visible.
      const owners = await queue.where('ownerKey').notEqual('').uniqueKeys();
      const foreignCounts = await Promise.all(
        owners.flatMap(owner =>
          typeof owner === 'string' && !matchesOwner(ownerKey, owner)
            ? states.map(state => queue.where('[ownerKey+status]').equals([owner, state]).count())
            : []
        )
      );
      return foreignCounts.reduce((remaining, count) => remaining - count, total);
    });
  },
  async listAll(ownerKey) {
    const tasks = await hospitalDB.syncQueue.toArray();
    return tasks.filter(task => matchesOwner(ownerKey, task.ownerKey));
  },
  async listRecent(limit, ownerKey) {
    return hospitalDB.syncQueue
      .orderBy('timestamp')
      .reverse()
      .filter(task => task.status !== 'RETIRED' && matchesOwner(ownerKey, task.ownerKey))
      .limit(limit)
      .toArray();
  },
  async claimReadyPending(
    now: number,
    limit: number,
    ownerKey: string | null | undefined,
    claim: SyncQueueLeaseClaim,
    accept?: (task: SyncTask) => boolean
  ): Promise<SyncTask[]> {
    return hospitalDB.transaction('rw', hospitalDB.syncQueue, async () => {
      const readState = (status: 'PENDING' | 'PROCESSING') =>
        hospitalDB.syncQueue
          .where('[status+timestamp]')
          .between([status, Dexie.minKey], [status, Dexie.maxKey], true, true)
          .filter(
            task =>
              matchesOwner(ownerKey, task.ownerKey) &&
              isReadyForClaim(task, now) &&
              (!accept || accept(task))
          )
          .limit(limit)
          .toArray();
      const candidates = await Promise.all([readState('PENDING'), readState('PROCESSING')]);
      // Each range is ordered already; its first limit rows contain every possible batch member.
      const readyTasks = candidates
        .flat()
        .sort((a, b) => a.timestamp - b.timestamp || (a.id ?? 0) - (b.id ?? 0))
        .slice(0, limit);

      const claimedTasks: SyncTask[] = [];
      for (const task of readyTasks) {
        if (!task.id) continue;
        const claimedTask: SyncTask = {
          ...task,
          status: 'PROCESSING',
          leaseOwner: claim.leaseOwner,
          leaseUntil: claim.leaseUntil,
          attemptId: claim.attemptId,
          processingStartedAt: now,
        };
        await hospitalDB.syncQueue.put(claimedTask);
        claimedTasks.push(claimedTask);
      }

      return claimedTasks;
    });
  },
  findReusableTask: findReusableSyncTask,
  async add(task) {
    await hospitalDB.syncQueue.add(task);
  },
  async saveDailyRecordWithTask(record, task, patchWrite, wholeRecordBase, authoringSession) {
    // Dexie.waitFor keeps an enclosing transaction (a backup import) alive across the module load.
    const { saveDailyRecordInOutbox, foldWriteIntoOutbox } =
      await Dexie.waitFor(loadDailyRecordOutbox());
    const save = () => saveDailyRecordInOutbox(record, task, patchWrite, wholeRecordBase);
    type Written = Awaited<ReturnType<typeof save>> | 'retained_for_owner';
    // Checked in the transaction that writes: logout clears the days in one of its own.
    const written: Written = await hospitalDB.transaction(
      'rw',
      hospitalDB.dailyRecords,
      hospitalDB.syncQueue,
      (): Promise<Written> =>
        isAuthoringSessionCurrent(authoringSession)
          ? save()
          : retainForAuthor(
              task.type === 'UPDATE_DAILY_RECORD'
                ? foldWriteIntoOutbox({
                    task,
                    existing: null,
                    stored: undefined,
                    unresolved: [],
                    rebase: undefined,
                    wholeRecordBase,
                    patchWrite,
                  })
                : task,
              authoringSession
            )
    );
    if (written === 'retained_for_owner') return written;
    const { mode, persistedRecord } = written;
    const transaction = Dexie.currentTransaction;
    if (transaction)
      transaction.on('complete', () => mirrorTransactionalDailyRecordWrite(persistedRecord));
    else mirrorTransactionalDailyRecordWrite(persistedRecord);
    return mode;
  },
  async replacePendingDailyRecordWithTask(record, task, expectedTask) {
    if (!task.id) return false;
    const replaced = await hospitalDB.transaction(
      'rw',
      hospitalDB.dailyRecords,
      hospitalDB.syncQueue,
      async () => {
        const existing = await hospitalDB.syncQueue.get(task.id!);
        if (
          !existing ||
          existing.status !== 'PENDING' ||
          existing.type !== task.type ||
          existing.key !== task.key ||
          !matchesOwner(task.ownerKey, existing.ownerKey) ||
          (expectedTask &&
            (existing.id !== expectedTask.taskId ||
              (existing.payload as Partial<DailyRecord> | null | undefined)?.lastUpdated !==
                expectedTask.recordRevision ||
              existing.syncContract?.mutationId !== expectedTask.mutationId))
        ) {
          return false;
        }
        await hospitalDB.dailyRecords.put(record);
        await hospitalDB.syncQueue.put({ ...existing, ...task, id: existing.id });
        return true;
      }
    );
    if (replaced) mirrorTransactionalDailyRecordWrite(record);
    return replaced;
  },
  async adoptAuthoritativeDailyRecord(authoritativeRecord, ownerKey, buildReplacement) {
    const { adoptAuthoritativeDailyRecordInOutbox } = await loadAuthorityAck();
    const outcome = await adoptAuthoritativeDailyRecordInOutbox(
      authoritativeRecord,
      ownerKey,
      buildReplacement
    );
    if (outcome.record) mirrorTransactionalDailyRecordWrite(outcome.record);
    return outcome;
  },
  deletePendingByKey: (type, key, ownerKey, mutationId) =>
    withPendingTask(
      type,
      key,
      ownerKey,
      mutationId,
      async task => {
        await hospitalDB.syncQueue.delete(task.id);
        return true;
      },
      task => !task.syncContract?.mutationIds?.some(id => id !== mutationId)
    ),
  // A confirmed write can also be one of the mutations compacted into the task, which another
  // tab's confirmed command may since have rebuilt with a new identity: its fields still take the
  // values the server now holds as their base (SAVE-02), and the hold stays with the newest one.
  releasePreOutboxHoldByKey: (type, key, ownerKey, mutationId, confirmedValues = {}) =>
    withPendingTask(
      type,
      key,
      ownerKey,
      undefined,
      async task => {
        const base = task.patchBaseValues ?? {};
        const confirmed = Object.entries(confirmedValues).filter(([path]) =>
          Object.hasOwn(base, path)
        );
        const releasesHold = matchesMutation(task, mutationId);
        if (!releasesHold && !confirmed.length) return false;
        // Confirmed or offline-failed, a write folded into a held conflict leaves that conflict
        // held for review instead of reactivating it as PENDING (W12-CW11, W20-Q1).
        const heldAgain = releasesHold ? task.conflictBeforeDirectWrite : undefined;
        const currentPayload = task.payload as DailyRecord | undefined;
        const confirmedMatchingPaths = new Set(
          Object.entries(confirmedValues)
            .filter(
              ([path, value]) =>
                currentPayload !== undefined &&
                hasSameComparableValue(getValueAtPath(currentPayload, path), value)
            )
            .map(([path]) => path)
        );
        const existingPaths = task.syncContract?.changedPaths;
        const prunedPaths =
          existingPaths && confirmedMatchingPaths.size > 0
            ? existingPaths.filter(path => !confirmedMatchingPaths.has(path))
            : undefined;
        const shouldPruneConfirmedPaths = Boolean(
          prunedPaths &&
          prunedPaths.length > 0 &&
          prunedPaths.length < (existingPaths?.length ?? 0) &&
          task.syncContract
        );
        const nextSyncContract =
          shouldPruneConfirmedPaths && task.syncContract && prunedPaths
            ? { ...task.syncContract, changedPaths: prunedPaths }
            : undefined;
        const updatedBaseEntries = Object.entries({
          ...base,
          ...Object.fromEntries(confirmed),
        });
        const nextPatchBaseValues = shouldPruneConfirmedPaths
          ? Object.fromEntries(
              updatedBaseEntries.filter(([path]) => !confirmedMatchingPaths.has(path))
            )
          : confirmed.length
            ? Object.fromEntries(updatedBaseEntries)
            : undefined;
        const nextPatchBaseRevisions =
          shouldPruneConfirmedPaths && task.patchBaseRevisions
            ? Object.fromEntries(
                Object.entries(task.patchBaseRevisions).filter(
                  ([path]) => !confirmedMatchingPaths.has(path)
                )
              )
            : undefined;
        await hospitalDB.syncQueue.update(task.id, {
          ...(releasesHold
            ? {
                nextAttemptAt: 0,
                preOutboxHoldState: undefined,
                preOutboxHoldOwner: undefined,
                preOutboxHoldUntil: undefined,
                preOutboxHoldReason: undefined,
                preOutboxHoldHeartbeatAt: undefined,
                conflictBeforeDirectWrite: undefined,
              }
            : {}),
          ...(heldAgain ? { ...heldAgain, status: 'CONFLICT' as const } : {}),
          ...(nextSyncContract ? { syncContract: nextSyncContract } : {}),
          ...(nextPatchBaseValues ? { patchBaseValues: nextPatchBaseValues } : {}),
          ...(nextPatchBaseRevisions ? { patchBaseRevisions: nextPatchBaseRevisions } : {}),
        });
        return releasesHold;
      },
      task =>
        matchesMutation(task, mutationId) ||
        Boolean(mutationId && task.syncContract?.mutationIds?.includes(mutationId))
    ),
  renewPreOutboxHoldByKey: (type, key, ownerKey, mutationId, holdOwner, now, holdForMs) =>
    withPendingTask(
      type,
      key,
      ownerKey,
      mutationId,
      async task => {
        const nextHoldUntil = now + holdForMs;
        await hospitalDB.syncQueue.update(task.id, {
          nextAttemptAt: nextHoldUntil,
          preOutboxHoldUntil: nextHoldUntil,
          preOutboxHoldHeartbeatAt: now,
        });
        return true;
      },
      task =>
        task.preOutboxHoldState === 'AWAITING_REMOTE_ACK' &&
        task.preOutboxHoldOwner === holdOwner &&
        (task.preOutboxHoldUntil || 0) > now
    ),
  requeueQuarantinedTask,
  discardQuarantinedTask,
  releaseClosedWindowRefusals,
  async update(taskId, patch) {
    await hospitalDB.syncQueue.update(taskId, patch);
  },
  async renewClaim(taskId, leaseUntil, claim) {
    return hospitalDB.transaction('rw', hospitalDB.syncQueue, async () => {
      const task = await hospitalDB.syncQueue.get(taskId);
      if (!task || !matchesTaskClaim(task, claim)) return null;
      await hospitalDB.syncQueue.update(taskId, { leaseUntil });
      return { ...task, leaseUntil };
    });
  },
  updateClaimed: (taskId, patch, claim) =>
    hospitalDB.transaction('rw', hospitalDB.syncQueue, async () => {
      if (!matchesTaskClaim(await hospitalDB.syncQueue.get(taskId), claim)) return false;
      await hospitalDB.syncQueue.update(taskId, patch);
      return true;
    }),
  async delete(taskId) {
    await hospitalDB.syncQueue.delete(taskId);
  },
  async deleteClaimed(taskId, claim, authoritativeRecord) {
    const { completeClaimedSyncTask } = await loadAuthorityAck();
    const result = await completeClaimedSyncTask(
      {
        db: hospitalDB,
        matchesClaim: matchesTaskClaim,
        pending: listDailyRecordProjectionHolders,
      },
      taskId,
      claim,
      authoritativeRecord
    );
    if (result.adopted && authoritativeRecord)
      mirrorTransactionalDailyRecordWrite(authoritativeRecord);
    return result.deleted;
  },
  async readTelemetryInputs(ownerKey) {
    const rows: SyncQueueTelemetryRow[] = [];
    let foreignCount = 0;
    const firstLiveStatus = LIVE_STATUSES[0] ?? 'CONFLICT';
    const lastLiveStatus = LIVE_STATUSES[LIVE_STATUSES.length - 1] ?? 'PROCESSING';
    const tasks = await hospitalDB.syncQueue
      .where('status')
      .between(firstLiveStatus, lastLiveStatus, true, true)
      .toArray();
    for (const task of tasks) {
      if (matchesOwner(ownerKey, task.ownerKey)) {
        rows.push({
          status: task.status,
          timestamp: task.timestamp,
          origin: task.origin,
          retryCount: task.retryCount,
        });
      } else {
        foreignCount += 1;
      }
    }
    return { rows, foreignCount };
  },
  async countAlertTasks(ownerKey) {
    const [totalFailed, totalConflict] = await Promise.all([
      hospitalDB.syncQueue.where('status').equals('FAILED').count(),
      hospitalDB.syncQueue.where('status').equals('CONFLICT').count(),
    ]);
    if (totalFailed === 0 && totalConflict === 0) {
      return { failed: 0, conflict: 0 };
    }
    const [failedRows, conflictRows] = await Promise.all([
      totalFailed > 0
        ? hospitalDB.syncQueue.where('status').equals('FAILED').toArray()
        : Promise.resolve([]),
      totalConflict > 0
        ? hospitalDB.syncQueue.where('status').equals('CONFLICT').toArray()
        : Promise.resolve([]),
    ]);
    return {
      failed: failedRows.filter(task => matchesOwner(ownerKey, task.ownerKey)).length,
      conflict: conflictRows.filter(task => matchesOwner(ownerKey, task.ownerKey)).length,
    };
  },
});
