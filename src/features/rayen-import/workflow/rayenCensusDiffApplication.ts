import { applyCensusImportDiff, type ApplyResult } from '../domain/applyCensusImportDiff';
import { buildRayenStructuralPersistenceBase } from '../domain/rayenStructuralPersistenceBase';
import type { CensusImportDiff, DischargeEntry } from '../contracts/censusImportDiff';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { RayenSyncRun } from '../domain/rayenSyncHistory';
import { mergeRayenSyncHistory, type RayenSyncPerformanceDelta } from '@/types/domain/rayenSync';
import type { LocalDailyRecordReadResult } from '@/services/repositories/contracts/dailyRecordQueries';
import { elapsedMilliseconds } from '../domain/rayenSyncPerformance';
import {
  runExclusiveDailyRecordWrite,
  type DailyRecordWriteLease,
} from '@/services/repositories/dailyRecordWriteCoordinator';
import { rayenCheckpointOptions } from '../domain/rayenCensusPersistenceGuard';
import {
  isRayenCensusWriteSettled,
  resolveConfirmedRayenCensusHandoff,
  resolveStructuralStageResult,
  type ConfirmedRayenCensusHandoff,
  type RayenCensusPersistencePayload,
  type StructuralStageResult,
} from '../domain/rayenCensusPersistenceGuard';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import {
  isDailyRecordWriteRejectedResult,
  toDailyRecordWriteError,
} from '@/services/repositories/contracts/dailyRecordResults';
import { arePatchValuesDeepEqual } from '@/utils/patchValueEquality';
import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import type { QueryClient } from '@tanstack/react-query';
import { setRemoteConfirmedDailyRecordQueryData } from '@/hooks/controllers/dailyRecordConfirmedCacheController';
import { markDailyRecordRemoteConfirmed } from '@/hooks/controllers/dailyRecordFreshnessGateController';
import type { AuthoringSessionGuard } from '@/services/session/authoringSession';

const structuralState = (record: DailyRecord) => ({
  beds: record.beds,
  activeExtraBeds: record.activeExtraBeds ?? [],
  discharges: record.discharges ?? [],
  transfers: record.transfers ?? [],
  cma: record.cma ?? [],
  rayenBedCollisionResolutions: record.rayenBedCollisionResolutions ?? [],
});

/** Metadata-only checkpointing is safe only when reconciliation leaves all structural state intact. */
export const hasUnchangedRayenStructuralState = (
  before: DailyRecord,
  after: DailyRecord
): boolean => arePatchValuesDeepEqual(structuralState(before), structuralState(after));

export interface ConfirmedRayenCensusApplyResult extends ApplyResult {
  confirmedHandoff: ConfirmedRayenCensusHandoff;
  structuralStage: StructuralStageResult;
  deferredHistoricalDischarges?: readonly DischargeEntry[];
  /** Admissions/moves held back until deferred historical discharges are confirmed on their prior day. */
  deferredHistoricalDependentsCount?: number;
}

/**
 * Separates operations that depend on a bed vacated by a prior-day historical discharge so
 * a replacement or move never evicts the prior occupant before its historical movement is
 * authoritatively confirmed on `D-1`.
 */
const deferHistoricalDependentOperations = (
  persistenceBase: DailyRecord,
  diff: CensusImportDiff
): { immediateDiff: CensusImportDiff; deferredDependentsCount: number } => {
  const historicalDischarges = diff.discharges.filter(
    entry =>
      Boolean(entry.correctedDay && entry.correctedDay < persistenceBase.date) &&
      Boolean(persistenceBase.beds[entry.bedId]?.patientName)
  );
  if (historicalDischarges.length === 0) {
    return { immediateDiff: diff, deferredDependentsCount: 0 };
  }
  const blockedBeds = new Set(historicalDischarges.map(entry => entry.bedId));
  const deferredMoves = new Set<CensusImportDiff['moves'][number]>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const move of diff.moves) {
      if (!deferredMoves.has(move) && blockedBeds.has(move.toBedId)) {
        deferredMoves.add(move);
        blockedBeds.add(move.fromBedId);
        grew = true;
      }
    }
  }
  const deferredAdmissions = new Set(diff.admissions.filter(entry => blockedBeds.has(entry.bedId)));
  const deferredDependentsCount = deferredMoves.size + deferredAdmissions.size;
  if (deferredDependentsCount === 0) {
    return { immediateDiff: diff, deferredDependentsCount: 0 };
  }
  const deferredMoveTargets = new Set([...deferredMoves].map(move => move.toBedId));
  const deferredAdmissionBeds = new Set([...deferredAdmissions].map(entry => entry.bedId));
  return {
    immediateDiff: {
      ...diff,
      moves: diff.moves.filter(move => !deferredMoves.has(move)),
      admissions: diff.admissions.filter(entry => !deferredAdmissions.has(entry)),
      updates: diff.updates.filter(
        update => !deferredMoveTargets.has(update.bedId) && !deferredAdmissionBeds.has(update.bedId)
      ),
      ...(diff.confirmedCmaConversionBedIds
        ? {
            confirmedCmaConversionBedIds: diff.confirmedCmaConversionBedIds.filter(
              bedId => !deferredMoveTargets.has(bedId)
            ),
          }
        : {}),
      ...(diff.confirmedNeonatalHospitalizations
        ? {
            confirmedNeonatalHospitalizations: diff.confirmedNeonatalHospitalizations.filter(
              entry => !deferredMoveTargets.has(entry.bedId)
            ),
          }
        : {}),
    },
    deferredDependentsCount,
  };
};

/**
 * Applies a structural diff on behalf of the session that began the sync run. The day's write turn
 * may wait for another edit; each send happens only while that session still holds this tab.
 */
export type ApplyRayenCensusDiff = (
  record: DailyRecord,
  diff: CensusImportDiff,
  clinicalDay: string | undefined,
  session: AuthoringSessionGuard
) => Promise<ConfirmedRayenCensusApplyResult>;

interface RayenCensusDiffApplicationInput {
  ensureRun: () => RayenSyncRun;
  applyRunToRecord: (record: DailyRecord, diff: CensusImportDiff) => { record: DailyRecord };
  saveDailyRecord: (
    record: DailyRecord,
    expectedLastUpdated: string,
    writeLease: DailyRecordWriteLease,
    baseRecord: DailyRecord
  ) => Promise<RayenCensusPersistencePayload>;
  checkpointRepository: Pick<DailyRecordRepositoryPort, 'updatePartial'>;
  queryClient: QueryClient;
  loadAuthoritativeRecord: (date: string) => Promise<DailyRecord>;
  loadLocalRecord: (date: string) => Promise<LocalDailyRecordReadResult>;
  recordRunPerformance: (delta: RayenSyncPerformanceDelta, runId?: string) => void;
}

/** Applies and persists the structural census diff while timing only its aggregate write stage. */
export const createRayenCensusDiffApplication =
  ({
    ensureRun,
    applyRunToRecord,
    saveDailyRecord,
    checkpointRepository,
    queryClient,
    loadAuthoritativeRecord,
    loadLocalRecord,
    recordRunPerformance,
  }: RayenCensusDiffApplicationInput): ApplyRayenCensusDiff =>
  async (record, diff, clinicalDay = record.date, session) => {
    session.check();
    return runExclusiveDailyRecordWrite(
      record.date,
      async writeLease => {
        const run = ensureRun();
        let localResult = await loadLocalRecord(record.date);
        session.check();
        const writeCheckpoint = (baseRecord: DailyRecord, patch: DailyRecordPatch) =>
          checkpointRepository.updatePartial(baseRecord.date, patch, {
            ...rayenCheckpointOptions(baseRecord),
            dailyRecordWriteLease: writeLease,
          });
        if (localResult.pendingRayenHistory) {
          // Reconcile only audit metadata. The server wins ties and keeps its current run.
          // Normal atomic adoption retires the old task only after confirmation.
          const repair = await writeCheckpoint(record, {
            rayenSyncHistory: mergeRayenSyncHistory(
              localResult.pendingRayenHistory,
              record.rayenSyncHistory
            ),
            ...(record.rayenSync ? { rayenSync: record.rayenSync } : {}),
          });
          session.check();
          if (
            repair.state !== 'confirmed' ||
            repair.localCopy !== 'current' ||
            repair.confirmedRecord?.date !== record.date
          )
            throw toDailyRecordWriteError(
              repair,
              'El historial quedó pendiente. Vuelve a sincronizar.'
            );
          if (!hasUnchangedRayenStructuralState(record, repair.confirmedRecord))
            throw Object.assign(new Error('El censo cambió durante la sincronización.'), {
              name: 'ConcurrencyError',
            });
          record = repair.confirmedRecord;
          localResult = await loadLocalRecord(record.date);
          session.check();
        }
        const persistenceBase = buildRayenStructuralPersistenceBase(
          record,
          localResult.record,
          diff,
          {
            localWriteState: localResult.writeState,
          }
        );
        const { immediateDiff, deferredDependentsCount } = deferHistoricalDependentOperations(
          persistenceBase,
          diff
        );
        const result = applyCensusImportDiff(persistenceBase, immediateDiff, {
          idFactory: () => crypto.randomUUID(),
          actor: run.by,
          syncRunId: run.id,
        });
        // A prior-day movement is filed only after this selected-day CAS wins. Keep its
        // occupant until that movement is confirmed, otherwise the erasure guard restores it
        // through auto-merge and prevents clinical enrichment for every other patient.
        const deferredHistoricalDischarges = immediateDiff.discharges.filter(
          entry =>
            entry.correctedDay &&
            entry.correctedDay < record.date &&
            persistenceBase.beds[entry.bedId]?.patientName &&
            (!result.record.beds[entry.bedId]?.patientName ||
              (Boolean(entry.promotedClinicalCrib) &&
                result.record.beds[entry.bedId]?.clinicalEpisodeId !==
                  persistenceBase.beds[entry.bedId]?.clinicalEpisodeId)) &&
            !result.skipped.some(
              skipped => skipped.kind === 'discharge' && skipped.bedId === entry.bedId
            )
        );
        for (const entry of deferredHistoricalDischarges) {
          const preserved = persistenceBase.beds[entry.bedId];
          if (preserved) result.record.beds[entry.bedId] = preserved;
          if (
            entry.promotedClinicalCrib &&
            entry.promotedClinicalCrib.targetBedId !== entry.bedId
          ) {
            const preservedTarget = persistenceBase.beds[entry.promotedClinicalCrib.targetBedId];
            if (preservedTarget) {
              result.record.beds[entry.promotedClinicalCrib.targetBedId] = preservedTarget;
            } else {
              delete result.record.beds[entry.promotedClinicalCrib.targetBedId];
            }
          }
        }
        const startedAt = Date.now();
        // applyCensusImportDiff stamps a new lastUpdated. CAS must keep the base record revision,
        // especially for a historical day, otherwise every legitimate save is 409.
        const canUseMetadataCheckpoint =
          !localResult.hasPendingWrites &&
          !localResult.hasPendingWritesForDate &&
          localResult.writeState === 'none' &&
          hasUnchangedRayenStructuralState(persistenceBase, result.record);
        let persistence: RayenCensusPersistencePayload;
        if (canUseMetadataCheckpoint) {
          const commitMetadataCheckpoint = async (base: DailyRecord) => {
            session.check();
            const checkpointStamped = applyRunToRecord(base, diff).record;
            return writeCheckpoint(base, {
              rayenSync: checkpointStamped.rayenSync,
              rayenSyncHistory: checkpointStamped.rayenSyncHistory,
            });
          };
          const isVersionConflict = (error: unknown): boolean =>
            error instanceof Error && error.name === 'ConcurrencyError';
          // Retry only a real version conflict. Newer audit events belong in the new stamp.
          let checkpoint = await commitMetadataCheckpoint(persistenceBase).catch(error => {
            if (!isVersionConflict(error)) throw error;
            return null;
          });
          if (
            !checkpoint ||
            (isDailyRecordWriteRejectedResult(checkpoint) &&
              (checkpoint.concurrencyConflict || isVersionConflict(checkpoint.blockingError)))
          ) {
            session.check();
            const fresh = await loadAuthoritativeRecord(persistenceBase.date);
            if (!hasUnchangedRayenStructuralState(persistenceBase, fresh)) {
              throw Object.assign(
                new Error('El censo cambió mientras se preparaba el checkpoint de sincronización.'),
                { name: 'ConcurrencyError' }
              );
            }
            checkpoint = await commitMetadataCheckpoint(fresh);
          }
          persistence = {
            record: checkpoint.confirmedRecord ?? persistenceBase,
            result: checkpoint,
          };
        } else {
          session.check();
          persistence = await saveDailyRecord(
            applyRunToRecord(result.record, diff).record,
            record.lastUpdated,
            writeLease,
            persistenceBase
          );
        }
        // Both routes require the server's stamp. A stale listener may return the pre-commit day.
        session.check();
        if (
          persistence.result &&
          isRayenCensusWriteSettled(persistence.result) &&
          (persistence.record.rayenSync?.runId !== run.id ||
            (canUseMetadataCheckpoint && !persistence.result.confirmedRecord))
        ) {
          const reread = await loadAuthoritativeRecord(persistenceBase.date);
          session.check();
          persistence = { ...persistence, record: reread };
        }
        const confirmedHandoff = resolveConfirmedRayenCensusHandoff(persistence, {
          date: persistenceBase.date,
          clinicalDay,
          runId: run.id,
          startedAt: run.startedAt,
          diff,
        });
        if (canUseMetadataCheckpoint && persistence.result?.state === 'confirmed') {
          const confirmedRecord = confirmedHandoff.record;
          await setRemoteConfirmedDailyRecordQueryData(
            queryClient,
            persistenceBase.date,
            confirmedRecord,
            { stillCurrent: session.isCurrent }
          );
          session.check();
          markDailyRecordRemoteConfirmed(persistenceBase.date, {
            source: 'write',
            remoteLastUpdated: confirmedRecord.lastUpdated,
            previousRecord: persistenceBase,
            confirmedRecord,
          });
        }
        const deferredEpisodes = new Set(
          deferredHistoricalDischarges.flatMap(entry => {
            const patient = persistenceBase.beds[entry.bedId];
            return [patient?.clinicalEpisodeId, patient?.clinicalCrib?.clinicalEpisodeId];
          })
        );
        const clinicalHandoff = {
          ...confirmedHandoff,
          safeClinicalEpisodeIds: confirmedHandoff.safeClinicalEpisodeIds.filter(
            id => !deferredEpisodes.has(id)
          ),
        };
        const structuralStage = resolveStructuralStageResult(clinicalHandoff);
        recordRunPerformance(
          {
            stagesMs: { persistence: elapsedMilliseconds(startedAt) },
            counters: { patches: 1 },
            coordination: {
              confirmedEpisodes: confirmedHandoff.safeClinicalEpisodeIds.length,
              omittedEpisodes: confirmedHandoff.isolatedConflicts.length,
            },
          },
          run.id
        );
        return {
          ...result,
          record: confirmedHandoff.record,
          confirmedHandoff: clinicalHandoff,
          structuralStage,
          ...(deferredHistoricalDischarges.length ? { deferredHistoricalDischarges } : {}),
          ...(deferredDependentsCount > 0
            ? { deferredHistoricalDependentsCount: deferredDependentsCount }
            : {}),
        };
      },
      { kind: 'structural_sync' }
    );
  };
