/**
 * The durable writer of the day and its outbox tasks. The outbox store loads it before editing is
 * available, including offline.
 */
import { isMovementField } from '@/domain/movements/movementReclassificationConcurrencyPolicy';
import {
  assertFullSaveNoteBase,
  assertPendingFullSaveBase,
  assertSameOccupantAtPath,
  hasSamePatchBaseValue,
  localProjectionIds,
  staleDailyRecordError,
} from '@/services/storage/sync/fullSaveNoteBaseGuard';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { RayenSyncEvent } from '@/types/domain/rayenSync';
import { applyPatches, pathsOverlap } from '@/utils/patchUtils';
import type { DailyRecordPatchWrite } from '@/services/storage/sync/syncQueuePorts';
import type { SyncTask } from '@/services/storage/syncQueueTypes';
// The replay-time occupant checks ship with the enqueue-time one, with the durable writer.
export {
  hasOtherOccupantInUntouchedBed,
  keepStoredNoteFields,
  stripStaleOccupantPaths,
} from '@/services/storage/sync/dayTaskReplayGuard';
import {
  stripStaleOccupantPaths,
  withVacatedSlots,
} from '@/services/storage/sync/dayTaskReplayGuard';
import { mergeMovementArrayById } from '@/services/repositories/conflictResolutionMovementMergePolicy';
import { mergeRayenSyncHistory } from '@/services/repositories/conflictResolutionPolicy';
import {
  getValueAtPath,
  hasSameComparableValue,
} from '@/services/repositories/conflictResolutionUtils';
import { ConcurrencyError } from '@/services/storage/syncErrorCatalog';
import { capturePatchBaseContext } from './dailyRecordPatchBase';
export { hasUnchangedPatchBase } from './dailyRecordPatchBase';
import { recordOperationalTelemetry } from '@/services/observability/operationalTelemetryRecorder';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import {
  findReusableSyncTask,
  listDailyRecordProjectionHolders,
  matchesOwner,
  selectReusableSyncTask,
} from '@/services/storage/sync/dexieSyncQueueQuarantine';
import {
  buildDailyRecordSyncContract,
  mergeSyncTaskContracts,
  resolveRecordBaseRevision,
} from '@/services/storage/sync/syncTaskContractPolicy';

type PendingProjectionRebase = (projection: DailyRecord, unresolved: SyncTask[]) => DailyRecord;

/** Journals keep concurrent ids; a Rayen entry changes only against its writer's base. */
const mergeJournalValue = (
  path: string,
  value: unknown,
  projected: unknown,
  base?: unknown
): unknown[] | null => {
  if (
    path === 'rayenSyncHistory' &&
    Array.isArray(value) &&
    (projected == null || Array.isArray(projected))
  ) {
    const current = projected as DailyRecord['rayenSyncHistory'];
    const currentById = new Map((current ?? []).map(event => [event.id, event]));
    const baseById = new Map(
      (Array.isArray(base) ? (base as RayenSyncEvent[]) : []).map(event => [event.id, event])
    );
    const incomingById = new Map((value as RayenSyncEvent[]).map(event => [event.id, event]));
    const changed = Array.from(incomingById.values()).filter(event => {
      const previous = baseById.get(event.id);
      if (hasSameComparableValue(event, previous)) return false;
      const stored = currentById.get(event.id);
      if (!hasSameComparableValue(stored, previous) && !hasSameComparableValue(stored, event)) {
        throw staleDailyRecordError('Otra pestaña cambió esta corrida Rayen');
      }
      return true;
    });
    return mergeRayenSyncHistory(current, changed);
  }
  return isMovementField(path) && Array.isArray(value) && Array.isArray(projected)
    ? mergeMovementArrayById(projected, value, true)
    : null;
};

/**
 * Default for a record queued without its base (a retry or an auto-merge of a write that already
 * reached the outbox): its changed paths are that write's latest intent.
 */
const buildRecordOverlayRebase = (
  record: DailyRecord,
  changedPaths: readonly string[] | undefined,
  isRemoteMerge: boolean
): PendingProjectionRebase | undefined => {
  const ownPaths = (changedPaths ?? []).filter(Boolean);
  if (!ownPaths.length || ownPaths.includes('*')) return undefined;
  return (projection, unresolved) => {
    const overlay = (
      target: DailyRecord,
      source: DailyRecord,
      paths: Iterable<string>,
      otherOccupant: DailyRecord
    ) => {
      const patch: DailyRecordPatch = {};
      for (const path of paths) {
        assertSameOccupantAtPath(path, source, otherOccupant);
        const value = getValueAtPath(source, path);
        patch[path] = mergeJournalValue(path, value, getValueAtPath(target, path)) ?? value;
      }
      return applyPatches(target, patch);
    };
    let base = projection;
    if (isRemoteMerge) {
      // Only a remote merge needs to collect the pending local fields it must retain.
      const paths = new Set(
        unresolved.flatMap(({ syncContract }) =>
          syncContract?.changedPaths?.length ? syncContract.changedPaths : ['*']
        )
      );
      if (paths.has('*'))
        throw new ConcurrencyError(
          'No se puede reconciliar una escritura pendiente sin sus rutas.'
        );
      base = overlay(record, projection, paths, record);
    }
    return { ...overlay(base, record, ownPaths, projection), lastUpdated: record.lastUpdated };
  };
};

/**
 * A new patch and the record it was computed from. When another accepted write already changed
 * the day's pending projection (another tab, or a read that showed an older copy), the patch is
 * prepared again on top of that projection. A path both writes changed follows the conflict
 * policy, not last-write-wins: append-only journals merge by id, anything else is rejected.
 */
export const buildPatchRebase =
  ({ baseRecord, patch, prepare }: DailyRecordPatchWrite): PendingProjectionRebase =>
  projection => {
    // Normalize the optimistic base just as persistence does before comparing its values.
    const storedBase = prepare(baseRecord, {});
    const storedProjection = prepare(projection, {});
    const rebasedPatch: DailyRecordPatch = {};
    Object.entries(patch).forEach(([path, value]) => {
      assertSameOccupantAtPath(path, storedBase, storedProjection);
      const projected = getValueAtPath(storedProjection, path);
      const original = getValueAtPath(storedBase, path);
      if (hasSamePatchBaseValue(original, projected) || hasSameComparableValue(value, projected)) {
        rebasedPatch[path] = value;
        return;
      }
      const merged = mergeJournalValue(path, value, projected, original);
      if (!merged) {
        throw staleDailyRecordError('Otra pestaña cambió este dato');
      }
      rebasedPatch[path] = merged;
    });
    return prepare(projection, rebasedPatch);
  };

/** Original values belong to the first pending edit of a field, even across compaction. */
const captureFieldBases = (
  previous: SyncTask | undefined,
  patchWrite: DailyRecordPatchWrite | undefined,
  strippedPaths: string[] = []
) => {
  const patchBaseValues = { ...previous?.patchBaseValues };
  const patchBaseRevisions = { ...previous?.patchBaseRevisions };
  const bases = {
    patchBaseValues,
    patchBaseRevisions,
    patchBaseContext: previous
      ? previous.patchBaseContext
      : patchWrite
        ? capturePatchBaseContext(patchWrite.baseRecord)
        : undefined,
  };
  if (!patchWrite) return bases;

  // Only capture bases for paths not already owned by a pending write on this day.
  const owned = previous ? (previous.syncContract?.changedPaths ?? ['*']) : [];
  const pathsToCapture = Object.keys(patchWrite.patch).filter(
    path => !owned.some(pending => pending === '*' || pathsOverlap(path, pending))
  );
  if (!pathsToCapture.length) return bases;
  // Where an edit was stripped, this write's base is the value that edit was written over,
  // never its unsent text (#1661): the server holding that value is not a change elsewhere.
  const heldBases: DailyRecordPatch = {};
  for (const path of strippedPaths) {
    if (Object.hasOwn(patchBaseValues, path)) heldBases[path] = patchBaseValues[path];
  }
  // Avoid a second full-record prepare/Zod parse inside the Dexie RW lock when no held edits
  // were stripped: baseRecord already holds the unpatched local state for those paths.
  const base =
    Object.keys(heldBases).length > 0
      ? patchWrite.prepare(applyPatches(patchWrite.baseRecord, heldBases), {})
      : patchWrite.baseRecord;
  const editRevision = resolveRecordBaseRevision(patchWrite.baseRecord);
  for (const path of pathsToCapture) {
    patchBaseValues[path] = getValueAtPath(base, path);
    // The revision of the copy that value came from: the census, or the held edit's own.
    const revision = Object.hasOwn(heldBases, path) ? patchBaseRevisions[path] : editRevision;
    if (revision === undefined) delete patchBaseRevisions[path];
    else patchBaseRevisions[path] = revision;
  }

  return bases;
};

/**
 * The outbox task one write leaves for the day. When an unresolved write still holds the stored
 * projection as its payload, the write lands on that projection and keeps that write's remote base.
 */
export const foldWriteIntoOutbox = ({
  task,
  existing,
  stored,
  unresolved,
  rebase,
  wholeRecordBase,
  patchWrite,
}: {
  task: SyncTask;
  existing: SyncTask | null;
  stored: DailyRecord | undefined;
  unresolved: SyncTask[];
  rebase: PendingProjectionRebase | undefined;
  wholeRecordBase?: DailyRecord;
  patchWrite?: DailyRecordPatchWrite;
}): SyncTask => {
  const owner = unresolved.find(
    candidate => stored && hasSameComparableValue(candidate.payload, stored)
  );
  if (!rebase) {
    assertPendingFullSaveBase({
      incoming: task.payload as DailyRecord,
      pending: unresolved,
      base: wholeRecordBase,
    });
  }
  // Common path: when the stored projection still matches the baseRecord the patch was
  // prepared against, task.payload is already prepare(stored, patch), avoiding 3 redundant
  // full-record Zod schema parses inside the Dexie RW transaction lock.
  const canReusePreparedPatchPayload = Boolean(
    stored &&
    patchWrite &&
    stored.lastUpdated === patchWrite.baseRecord.lastUpdated &&
    hasSameComparableValue(stored, patchWrite.baseRecord)
  );
  const rebased =
    stored && rebase && !canReusePreparedPatchPayload ? rebase(stored, unresolved) : null;
  const payload = rebased ?? (task.payload as DailyRecord);
  // A write that empties a bed or crib (a discharge, a transfer) strips unsent edits written for
  // the patient who leaves (ID-05) so they never carry onto the empty slot or its next occupant.
  const stripped =
    existing && stored
      ? stripStaleOccupantPaths(existing, stored, withVacatedSlots(stored, payload))
      : null;
  const held = stripped?.task ?? existing;
  const merged = mergeSyncTaskContracts(held?.syncContract, task.syncContract);
  // The held write's remote version stays this write's version, as for any compaction below.
  const previous = held ?? owner;
  const baseContract = previous?.syncContract;
  // A disjoint edit cannot clear another field's conflict, even during a direct write.
  const existingConflict =
    existing?.status === 'CONFLICT'
      ? {
          error: existing.error,
          lastErrorCode: existing.lastErrorCode,
          lastErrorCategory: existing.lastErrorCategory,
          lastErrorSeverity: existing.lastErrorSeverity,
          lastErrorAction: existing.lastErrorAction,
          lastErrorAt: existing.lastErrorAt,
        }
      : existing?.conflictBeforeDirectWrite;
  const heldConflict =
    existingConflict &&
    !(task.syncContract?.changedPaths ?? ['*']).some(path =>
      (existing?.syncContract?.changedPaths ?? ['*']).some(
        held => held === '*' || path === '*' || pathsOverlap(path, held)
      )
    )
      ? existingConflict
      : undefined;
  return {
    ...task,
    ...(!task.preOutboxHoldState && heldConflict
      ? { ...heldConflict, status: 'CONFLICT' as const }
      : {}),
    payload,
    conflictBeforeDirectWrite: task.preOutboxHoldState ? heldConflict : undefined,
    ...captureFieldBases(previous, patchWrite, stripped?.strippedPaths),
    localProjectionBaseIds: [...localProjectionIds(owner)],
    syncContract: {
      ...buildDailyRecordSyncContract(payload, merged),
      // A local edit is not a publication. Compaction keeps the unresolved remote base,
      // including an absent revision, even when the next write already carries the projection.
      ...(baseContract
        ? {
            expectedVersion: baseContract.expectedVersion,
            baseRevision: baseContract.baseRevision,
          }
        : {}),
    },
  };
};

/** Writes the day's record and its outbox task in one transaction. */
export const saveDailyRecordInOutbox = (
  record: DailyRecord,
  task: SyncTask,
  patchWrite?: DailyRecordPatchWrite,
  wholeRecordBase?: DailyRecord
): Promise<{ mode: 'created' | 'reused'; persistedRecord: DailyRecord }> => {
  const rebase = patchWrite
    ? buildPatchRebase(patchWrite)
    : buildRecordOverlayRebase(
        record,
        task.syncContract?.changedPaths,
        task.origin === 'conflict_auto_merge'
      );
  return hospitalDB
    .transaction('rw', hospitalDB.dailyRecords, hospitalDB.syncQueue, async () => {
      const stored = await hospitalDB.dailyRecords.get(record.date);
      // First: this may release a write without its copy, which must not be reused below.
      const holders = await listDailyRecordProjectionHolders(record.date, Boolean(stored));
      const existing = task.key
        ? task.type === 'UPDATE_DAILY_RECORD' && task.key === `daily:${record.date}`
          ? selectReusableSyncTask(holders, task.type, task.ownerKey, task)
          : await findReusableSyncTask(task.type, task.key, task.ownerKey, task)
        : null;
      if (!rebase) {
        assertFullSaveNoteBase(record, stored, wholeRecordBase);
      }
      const nextTask = foldWriteIntoOutbox({
        task,
        existing,
        rebase,
        stored,
        wholeRecordBase,
        patchWrite,
        unresolved: holders.filter(
          candidate =>
            candidate.type === task.type && matchesOwner(task.ownerKey, candidate.ownerKey)
        ),
      });
      const persistedRecord = nextTask.payload as DailyRecord;
      await hospitalDB.dailyRecords.put(persistedRecord);
      if (existing?.id) {
        await hospitalDB.syncQueue.put({ ...existing, ...nextTask, id: existing.id });
        return { mode: 'reused' as const, persistedRecord };
      }
      await hospitalDB.syncQueue.add(nextTask);
      return { mode: 'created' as const, persistedRecord };
    })
    .catch(error => {
      // A refused stale write leaves nothing behind; the caller gets the conflict.
      if (error instanceof ConcurrencyError) {
        recordOperationalTelemetry({
          category: 'sync',
          operation: 'sync_queue_task_conflict',
          status: 'degraded',
          runtimeState: 'recoverable',
          issues: [error.message],
          context: {
            type: task.type,
            date: record.date,
            contexts: task.contexts,
            origin: task.origin,
          },
        });
      }
      throw error;
    });
};

/** A remote-first full save must validate its note base before reaching the network. */
export const assertWholeRecordNoteBase = (record: DailyRecord, base?: DailyRecord): Promise<void> =>
  hospitalDB.transaction('r', hospitalDB.dailyRecords, async () => {
    const stored = await hospitalDB.dailyRecords.get(record.date);
    assertFullSaveNoteBase(record, stored, base);
  });
