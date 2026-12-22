import type { UserRole } from '@/types/authRoleTypes';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import type {
  HistoricalCudyrBatchExecutionResult,
  HistoricalCudyrBatchItem,
} from '../contracts/clinicalFillContracts';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { assertPreviousCensusDate } from '../domain/rayenPlanningStop';
import {
  indexHistoricalCudyrTargets,
  resolveHistoricalCudyrBatchOperation,
} from '../domain/historicalCudyrPatch';
import { readClinicalFillDerivedView } from './clinicalFillDerivedView';
import { canApplyPreviousDayCudyr } from '@/shared/access/censusDayWriteAccessPolicy';

type ApplyClinicalEnrichmentBatch =
  typeof import('./applyClinicalEnrichmentBatch').applyClinicalEnrichmentBatch;

const uniqueBatchItems = (items: HistoricalCudyrBatchItem[]): HistoricalCudyrBatchItem[] => [
  ...new Map(items.map(item => [item.clinicalEpisodeId, item])).values(),
];

/**
 * Persists the previous census day's CUDYR values through the same authoritative callable used
 * for the current day. The target record owns the clinical mutation while sourceRecord proves the
 * user-initiated synchronization run; no per-record writer participates.
 */
export const applyHistoricalCudyrBatchAuthoritatively = async ({
  checkSession,
  dailyRecord,
  sourceRecord,
  censusDay,
  items,
  role,
  runId,
  applyBatch,
}: {
  checkSession?: () => void;
  dailyRecord: DailyRecordRepositoryPort;
  sourceRecord: DailyRecord;
  censusDay: string;
  items: HistoricalCudyrBatchItem[];
  role: UserRole | null;
  runId: string;
  applyBatch?: ApplyClinicalEnrichmentBatch;
}): Promise<HistoricalCudyrBatchExecutionResult> => {
  const session = guardAuthoringSession();
  const check = () => {
    checkSession?.();
    session.check();
  };
  check();
  const uniqueItems = uniqueBatchItems(items);
  if (uniqueItems.length === 0) return { results: [] };
  const readDay = async () => {
    check();
    const day = await dailyRecord.getAuthoritativeForDate(censusDay);
    check();
    assertPreviousCensusDate(censusDay, day);
    return day;
  };
  const historicalRecord = canApplyPreviousDayCudyr({
    censusDay,
    sourceDate: sourceRecord.date,
    role,
  })
    ? await readDay()
    : null;
  // A missing census before planning is not applicable. A missing write base later must stop the batch.
  if (!historicalRecord) {
    return {
      results: uniqueItems.map(({ clinicalEpisodeId }) => ({
        clinicalEpisodeId,
        persisted: false,
        changed: false,
        applicable: false,
      })),
    };
  }
  const historicalView = await readClinicalFillDerivedView(historicalRecord, readDay);
  check();
  const resolveItems = (record: DailyRecord, batch: HistoricalCudyrBatchItem[]) => {
    const targets = indexHistoricalCudyrTargets(record);
    return batch.map(({ clinicalEpisodeId, cudyr }) => ({
      clinicalEpisodeId,
      ...resolveHistoricalCudyrBatchOperation(record, clinicalEpisodeId, cudyr, targets),
    }));
  };
  const resolutions = resolveItems(historicalView.record, uniqueItems);
  const effectiveResolutions = new Map(
    resolutions.map(resolution => [resolution.clinicalEpisodeId, resolution])
  );
  const authoritativeItems = uniqueItems.filter(
    item => effectiveResolutions.get(item.clinicalEpisodeId)?.operation
  );
  const rebuildOperations = (record: DailyRecord) => {
    const rebuilt = resolveItems(record, authoritativeItems);
    // Isolate an episode that moved or disappeared without aborting the rest of the batch.
    rebuilt.forEach(resolution =>
      effectiveResolutions.set(resolution.clinicalEpisodeId, resolution)
    );
    return rebuilt.flatMap(({ operation }) => (operation ? [operation] : []));
  };
  const operations = resolutions.flatMap(({ operation }) => (operation ? [operation] : []));
  let persistence: HistoricalCudyrBatchExecutionResult['persistence'];
  let retries = 0;
  if (operations.length > 0) {
    const authoritativeApplyBatch =
      applyBatch ?? (await import('./applyClinicalEnrichmentBatch')).applyClinicalEnrichmentBatch;
    check();
    const batchResult = await authoritativeApplyBatch({
      checkSession: check,
      record: historicalView.day,
      authorityDate: sourceRecord.date,
      runId,
      operations,
      rebuildOperations,
      refreshRecord: async () => {
        const fresh = await readDay();
        if (!fresh) throw new Error('No existe el censo histórico para archivar CUDYR.');
        const view = await readClinicalFillDerivedView(fresh, readDay, historicalView);
        check();
        return view.record;
      },
      refreshCommittedRecord: readDay,
    });
    check();
    persistence = batchResult.persistence;
    retries = batchResult.retries ?? 0;
  }

  return {
    results: uniqueItems.map(({ clinicalEpisodeId }) => {
      const resolution = effectiveResolutions.get(clinicalEpisodeId);
      const matched = Boolean(resolution?.matched);
      return {
        clinicalEpisodeId,
        persisted: matched && !resolution?.administrativeOverridePreserved,
        changed: Boolean(resolution?.operation),
        ...(!matched ? { applicable: false as const } : {}),
        ...(resolution?.administrativeOverridePreserved
          ? { administrativeOverridePreserved: true as const }
          : {}),
      };
    }),
    ...(persistence ? { persistence } : {}),
    ...(!persistence && retries > 0 ? { retries } : {}),
  };
};
