import { getDocFromServer } from 'firebase/firestore';
import { withTimeout } from '@/services/utils/networkUtils';
import type { SyncTask } from '@/services/storage/syncQueueTypes';
import type {
  SyncTransportPort,
  SyncTransportResult,
} from '@/services/storage/sync/syncQueuePorts';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import { measureRepositoryOperation } from '@/services/repositories/repositoryPerformance';
import { docToRecord, getRecordDocRef } from '@/services/storage/firestore/firestoreShared';
import { defaultFirestoreServiceRuntime } from '@/services/storage/firestore/firestoreServiceRuntime';
import type { FirestoreServiceRuntimePort } from '@/services/storage/firestore/firestoreServiceRuntime';
import {
  ConcurrencyError,
  createDailyRecordBaseReviewError,
} from '@/services/storage/syncErrorCatalog';
import {
  getValueAtPath,
  hasSameComparableValue,
  normalizeChangedPaths,
} from '@/services/repositories/conflictResolutionUtils';
import {
  evaluateDailyRecordClinicalAuthority,
  recordClinicalAuthorityTelemetry,
  recordClinicalEpisodeIdCoverageTelemetry,
} from '@/services/repositories/dailyRecordClinicalAuthorityPolicy';
import { saveDailyRecordWithClinicalAuthorityCallable } from '@/services/storage/firestore/dailyRecordAuthorityCallableClient';
import {
  recordSyncQueueStaleOccupantDiscardedTelemetry,
  recordSyncQueueTruthSelectionTelemetry,
} from '@/services/storage/sync/syncQueueTelemetryController';
import { dispatchSyncStaleOccupantDiscarded } from '@/shared/storage/syncStaleOccupantEvent';
import {
  assertNoSamePathRemoteMutation,
  assertUnchangedReplayPatchBase,
  hasRemoteAppliedMutation,
  withOwnEarlierWriteAsBase,
} from '@/services/storage/sync/firestoreSyncConflictPolicy';
import {
  plainDayFieldReplayPaths,
  replayPlainDayFields,
  withoutUnchangedPlainDayFields,
} from './plainDayFieldReplay';
import { resolveRecordBaseRevision } from './syncTaskContractPolicy';
import { applyPatches } from '@/utils/patchUtils';
import { applyDailyRecordStaffingCompatibility } from '@/domain/staff/dailyRecordStaffingCompatibility';
import { STAFFING_PATH } from '@/services/storage/firestore/firestoreDailyRecordAuthorityRouting';
import { runSyncTaskOverride } from '@/shared/runtime/localRuntimeOverrides';
import {
  assertKnownWholeRecordBase,
  assertNursingHandoffRecoveryBase,
  assertSyncQueueConcurrency,
  getRemoteLastUpdated,
  isWholeRecordTask,
  validateMergedRecord,
  prepareNursingHandoffRecoveryTask,
  shouldRevalidateAgainstRemote,
} from './firestoreSyncTransportGuards';

interface ResolvedSyncRecordForTask {
  record: DailyRecord;
  resolution: NonNullable<SyncTask['syncContract']>['resolution'];
  acceptedVersion?: string;
  /** Replay only the remaining changes after a partial acknowledgement. */
  plainPaths?: string[];
  replayMutationId?: string;
  discarded?: boolean;
  freshBase?: Pick<NonNullable<SyncTask['syncContract']>, 'expectedVersion' | 'baseRevision'>;
  publishTask?: SyncTask;
}

const copyFields = (target: DailyRecord, source: DailyRecord, paths: string[]) =>
  applyPatches(
    target,
    Object.fromEntries(paths.map(path => [path, getValueAtPath(source, path)])) as DailyRecordPatch
  );

/** The day task's occupant and replay checks, loaded with the outbox. */
type ReplayChecks = Pick<
  typeof import('./dexieDailyRecordOutbox'),
  | 'stripStaleOccupantPaths'
  | 'hasOtherOccupantInUntouchedBed'
  | 'hasUnchangedPatchBase'
  | 'keepStoredNoteFields'
>;

const resolveRecordForSyncTask = async (
  queuedTask: SyncTask,
  queuedRecord: DailyRecord,
  runtime: FirestoreServiceRuntimePort,
  checks: ReplayChecks
): Promise<ResolvedSyncRecordForTask> => {
  let task = queuedTask;
  let record = queuedRecord;
  const docRef = getRecordDocRef(record.date, runtime);
  const remoteSnap = await withTimeout(
    getDocFromServer(docRef),
    15_000,
    `Tiempo de espera agotado al consultar el servidor para ${record.date}.`
  );
  if (!remoteSnap.exists()) {
    if (task.nursingHandoffRecovery)
      throw new ConcurrencyError('La entrega retenida requiere revisar el censo que falta.');
    assertKnownWholeRecordBase(task);
    return {
      record: checks.keepStoredNoteFields(task, record, undefined) ?? record,
      resolution: 'accepted',
      acceptedVersion: record.lastUpdated,
    };
  }

  const remoteData = remoteSnap.data() as Record<string, unknown>;
  const remoteLastUpdated = getRemoteLastUpdated(remoteData);
  // An earlier edit of this task the server saved while its answer was lost is this task's base.
  const ownTask = withOwnEarlierWriteAsBase(task, remoteData);
  task = ownTask;
  const { mutationId, mutationIds, changedPaths, expectedVersion, baseRevision } =
    ownTask.syncContract ?? {};
  const remoteRecord = docToRecord(remoteData, record.date);
  const alreadyApplied = (): ResolvedSyncRecordForTask => ({
    record: remoteRecord,
    resolution: 'already_applied',
    acceptedVersion: remoteLastUpdated,
  });
  let replayMutationId: string | undefined;
  if (hasRemoteAppliedMutation(task, remoteData.meta as Record<string, unknown> | undefined)) {
    // A compacted edit may still have unsent fields after its latest mutation was acknowledged.
    // Replaying those fields with the same id would silently skip them.
    if (!mutationIds?.some(id => id !== mutationId)) return alreadyApplied();
    if (
      changedPaths?.length &&
      changedPaths.every(
        path =>
          path !== '*' &&
          hasSameComparableValue(getValueAtPath(remoteData, path), getValueAtPath(record, path))
      )
    )
      return alreadyApplied();
    replayMutationId = `${mutationId}:compacted-remainder`;
  }
  assertNursingHandoffRecoveryBase(task, remoteData, remoteLastUpdated);
  // A confirmed mutation can be acknowledged above. An opaque legacy snapshot without a
  // trustworthy base cannot prove what it owns, so keep it for review instead of replaying it.
  assertKnownWholeRecordBase(task, remoteData);
  // Never carry edits across a change of patient in the bed or its clinical crib.
  const stripped = checks.stripStaleOccupantPaths(task, record, remoteRecord);
  if (stripped) {
    ({ task, record } = stripped);
    const remainingPathsCount = task.syncContract?.changedPaths?.length ?? 0;
    recordSyncQueueStaleOccupantDiscardedTelemetry(task, {
      strippedPaths: stripped.strippedPaths,
      strippedBedIds: stripped.strippedBedIds,
      remainingPathsCount,
      phase: 'replay',
    });
    dispatchSyncStaleOccupantDiscarded({
      date: record.date,
      bedIds: stripped.strippedBedIds,
      strippedCount: stripped.strippedPaths.length,
      phase: 'replay',
    });
    // Nothing else to publish: the stored day stays as it is, with visible notice & telemetry.
    if (!remainingPathsCount) return { ...alreadyApplied(), discarded: true };
  }

  const applied = assertUnchangedReplayPatchBase(task, remoteData, remoteRecord, record, ownTask);
  let remaining = task;
  if (applied.length) {
    const done = new Set(applied);
    const paths = normalizeChangedPaths(task.syncContract?.changedPaths).filter(
      path => !done.has(path)
    );
    if (!paths.length) return alreadyApplied();
    record = copyFields(record, remoteRecord, applied);
    remaining = { ...task, syncContract: { ...task.syncContract, changedPaths: paths } };
  }
  // Fields already stored must not be sent again with the remaining day edits.
  const plainPaths = plainDayFieldReplayPaths(remaining);
  if (plainPaths) return { record, resolution: 'accepted', publishTask: remaining, plainPaths };

  const rebasedPart = withoutUnchangedPlainDayFields(
    stripped ? task : ownTask,
    remoteRecord,
    stripped ? record : queuedRecord
  );
  const canRebasePatch = Boolean(
    rebasedPart &&
    checks.hasUnchangedPatchBase(rebasedPart, remoteRecord, stripped ? record : queuedRecord)
  );
  if (task.nursingHandoffRecovery) {
    const recoveryPaths = normalizeChangedPaths(task.syncContract?.changedPaths);
    record = copyFields(remoteRecord, record, recoveryPaths);
  }
  // Note fields outside this write's changed paths keep the stored day's values, before either
  // acceptance or conflict merging.
  record = checks.keepStoredNoteFields(task, record, remoteRecord) ?? record;
  const sameBaseVersion =
    !shouldRevalidateAgainstRemote(remoteLastUpdated, expectedVersion) &&
    (!canRebasePatch ||
      baseRevision === undefined ||
      baseRevision === resolveRecordBaseRevision(remoteRecord));
  const otherOccupantChanged = checks.hasOtherOccupantInUntouchedBed(task, record, remoteRecord);
  if (!stripped && sameBaseVersion && !otherOccupantChanged) {
    // When expectedVersion already matched remoteLastUpdated (and revision matched above) on a
    // granular patch task, server state has not advanced; keep the conservative wall-clock drift
    // guard only for opaque whole-record overwrites or legacy tasks lacking expectedVersion.
    if (isWholeRecordTask(task) || !expectedVersion) {
      assertSyncQueueConcurrency(record, remoteLastUpdated);
    }
    return {
      record,
      resolution: 'accepted',
      acceptedVersion: record.lastUpdated,
      replayMutationId,
    };
  }

  const canOverlayOnSameVersion = Boolean(
    sameBaseVersion && !isWholeRecordTask(task) && (stripped || otherOccupantChanged)
  );
  if (!canRebasePatch && !canOverlayOnSameVersion) {
    assertNoSamePathRemoteMutation(task, remoteData, remoteRecord, record, applied);
    throw new ConcurrencyError('Se detectó un conflicto remoto que requiere revisión manual.');
  }
  const changed = normalizeChangedPaths(task.syncContract?.changedPaths);
  // The captured bases prove these edits are independent. Apply the named values to the
  // stored day so a remote-priority merge cannot acknowledge an age it left unchanged.
  let merged = copyFields(remoteRecord, record, changed);
  if (changed.some(path => STAFFING_PATH.test(path)))
    merged = applyDailyRecordStaffingCompatibility(merged);
  const revalidatedRecord = validateMergedRecord(remoteRecord, record, merged);

  return {
    record: revalidatedRecord,
    resolution: 'merged',
    acceptedVersion: revalidatedRecord.lastUpdated,
    replayMutationId,
    publishTask: stripped?.task,
    freshBase:
      canRebasePatch && !task.nursingHandoffRecovery
        ? {
            expectedVersion: remoteLastUpdated,
            baseRevision: resolveRecordBaseRevision(remoteRecord),
          }
        : undefined,
  };
};

const assertResolvedClinicalAuthority = (
  task: SyncTask,
  resolved: ResolvedSyncRecordForTask
): void => {
  const authority = evaluateDailyRecordClinicalAuthority(resolved.record, {
    date: resolved.record.date,
    phase: 'sync_publish',
  });
  recordClinicalAuthorityTelemetry(authority);
  recordClinicalEpisodeIdCoverageTelemetry(resolved.record, {
    date: resolved.record.date,
    phase: 'sync_publish',
  });

  if (authority.status === 'blocked') {
    recordSyncQueueTruthSelectionTelemetry(task, {
      resolution: 'blocked',
      acceptedVersion: resolved.acceptedVersion,
      selectedTruth: 'blocked_before_publish',
    });
    throw new ConcurrencyError(
      `Sync queue: clinical authority blocked write for ${resolved.record.date}.`
    );
  }
};

const syncDailyRecord = async (
  queuedTask: SyncTask,
  record: DailyRecord,
  runtime: FirestoreServiceRuntimePort,
  assertCanPublish?: () => void
): Promise<SyncTransportResult | void> => {
  if (await runSyncTaskOverride(queuedTask)) return;
  const task = prepareNursingHandoffRecoveryTask(queuedTask);
  const occupants: ReplayChecks = await import('./dexieDailyRecordOutbox');
  return measureRepositoryOperation(
    'syncQueue.writeDailyRecord',
    async (): Promise<SyncTransportResult> => {
      const resolved = await resolveRecordForSyncTask(task, record, runtime, occupants);
      const publishTask = resolved.publishTask ?? task;
      if (resolved.resolution === 'already_applied') {
        recordSyncQueueTruthSelectionTelemetry(task, {
          resolution: resolved.resolution,
          acceptedVersion: resolved.acceptedVersion,
          selectedTruth: resolved.discarded ? 'stale_occupant_discarded' : 'remote_already_applied',
        });
        return { authoritativeRecord: resolved.record };
      }
      const recordToWrite = resolved.record;
      const { plainPaths, replayMutationId, freshBase } = resolved;
      if (plainPaths) {
        const replayed = await replayPlainDayFields(
          publishTask,
          recordToWrite,
          plainPaths,
          runtime,
          assertCanPublish
        );
        recordSyncQueueTruthSelectionTelemetry(task, {
          resolution: resolved.resolution,
          acceptedVersion: replayed.authoritativeRecord.lastUpdated,
          selectedTruth: 'legacy_direct_publish',
        });
        return replayed;
      }

      assertResolvedClinicalAuthority(task, resolved);

      assertCanPublish?.();
      const response = await saveDailyRecordWithClinicalAuthorityCallable(
        {
          date: recordToWrite.date,
          record: recordToWrite,
          expectedLastUpdated: freshBase?.expectedVersion ?? task.syncContract?.expectedVersion,
          mode: 'enforced',
          origin: task.origin,
          syncContract: {
            ...publishTask.syncContract,
            ...freshBase,
            ...(replayMutationId ? { mutationId: replayMutationId } : {}),
          },
        },
        assertCanPublish
      ).catch(error => {
        if (
          error instanceof ConcurrencyError &&
          error.reason === 'version_mismatch' &&
          isWholeRecordTask(task)
        ) {
          throw createDailyRecordBaseReviewError(error.message);
        }
        throw error;
      });
      const authoritativeRecord = response.recordState?.record;
      if (
        !authoritativeRecord ||
        authoritativeRecord.date !== recordToWrite.date ||
        authoritativeRecord.lastUpdated !== response.recordState?.lastUpdated
      ) {
        throw new ConcurrencyError(
          `Sync queue: authority omitted the committed record for ${recordToWrite.date}.`
        );
      }
      recordSyncQueueTruthSelectionTelemetry(task, {
        resolution: resolved.resolution,
        acceptedVersion: authoritativeRecord.lastUpdated,
        acceptedRevision: response?.revision,
        selectedTruth: 'authority_intent_invariants',
      });
      return { authoritativeRecord };
    },
    { thresholdMs: 180, context: record.date }
  );
};

export const createFirestoreSyncTransport = (
  runtime: FirestoreServiceRuntimePort = defaultFirestoreServiceRuntime
): SyncTransportPort => ({
  async run(task: SyncTask, assertCanPublish?: () => void) {
    switch (task.type) {
      case 'ARCHIVE_CUDYR':
        await import('./cudyrArchiveTransport').then(({ replayCudyrArchive }) =>
          replayCudyrArchive(task, runtime)
        );
        return;
      case 'UPDATE_DAILY_RECORD':
        return syncDailyRecord(task, task.payload as DailyRecord, runtime, assertCanPublish);
      default:
        throw new Error(`[SyncQueue] Unsupported task type: ${String(task.type)}`);
    }
  },
});
