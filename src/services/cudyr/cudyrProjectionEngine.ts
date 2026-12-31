import type { CudyrDailyExclusion } from '@/types/domain/cudyrExclusion';
import type {
  CudyrArchivedDayCoverage,
  CudyrReportDataset,
  CudyrReportDayCoverage,
  CudyrReportMovement,
  CudyrReportRow,
} from '@/types/domain/cudyrReport';
import type { ArchivedCudyrSupplement } from './cudyrSupplementService';
import type { CudyrVerifiedContext } from './cudyrVerifiedContext';
import type { loadCudyrCensusSources } from './cudyrCensusSourceService';
import { applyCudyrCensusApprovals } from './cudyrCensusApproval';
import { applyCudyrCensusContinuity } from './cudyrCensusContinuity';
import { applyCudyrCensusEvidence } from './cudyrCensusSource';
import { applyCudyrFirstNightRecovery } from './cudyrFirstNightRecovery';
import { applyCudyrMonthlyAbsenceLinks } from './cudyrMonthlyAbsenceLinks';
import {
  importedCudyrBelongsToPatient,
  isAdministrativeCudyrAdjustment,
} from '@/domain/evaluationScales/importedCudyr';
import {
  applyCudyrMonthlySources,
  cudyrApplicationSourceDate,
  isEloisaCudyr,
} from './cudyrMonthlyProjection';
import {
  buildCudyrNeonatalContexts,
  extendCudyrNeonatalContextsForContinuity,
  type CudyrMaternalStructuredName,
  type CudyrNeonatalContext,
  type CudyrNeonatalContextMap,
} from './cudyrNeonatalIdentity';
import { buildCudyrReport, type CudyrReportInput } from './cudyrReportModel';
import { collectCudyrArchiveFacts, collectCudyrDailyFacts } from './cudyrReportFacts';
import { applyCudyrVerifiedContexts } from './cudyrVerifiedContext';
import { cudyrArchiveCoverage } from './cudyrArchiveCoverage';

/** R8-03 & R8-04: True iff `patient.evaluationScores.cudyr` is a timed official Eloísa evening score on `censusDate`. */
export const isOfficialTimedDailyCudyrScore = (
  patient: Parameters<typeof importedCudyrBelongsToPatient>[0],
  censusDate: string
): boolean => {
  const cudyr = patient?.evaluationScores?.cudyr;
  if (!cudyr?.source || !cudyr.recordedAt || !/^[A-D][1-3]$/.test(String(cudyr.category || ''))) {
    return false;
  }
  if (isAdministrativeCudyrAdjustment({ source: cudyr.source }) || !isEloisaCudyr(cudyr.source)) {
    return false;
  }
  if (!importedCudyrBelongsToPatient(patient, censusDate)) return false;
  return cudyrApplicationSourceDate(cudyr.recordedAt) === censusDate;
};

export interface SerializedNeonatalContext {
  isNewborn: boolean;
  maternalRut?: string;
  maternalName?: string;
  maternalStructuredNames: CudyrMaternalStructuredName[];
  archivedDocuments: string[];
}

export interface CudyrFrozenDayContext {
  neonatalContexts: Record<string, SerializedNeonatalContext>;
  /** Movements recorded on this day's census (`censusDate === date`) for cross-day discharge reconciliation. */
  dailyMovements?: CudyrReportMovement[];
}

export interface CudyrFrozenDayInput {
  date: string;
  rows: CudyrReportRow[];
  coverage: CudyrReportDayCoverage;
  archive?: CudyrArchivedDayCoverage;
  exclusions?: CudyrDailyExclusion[];
  context?: CudyrFrozenDayContext;
}

export interface ProjectCudyrPeriodParams {
  input: CudyrReportInput;
  supplements: ArchivedCudyrSupplement[];
  reviews: CudyrVerifiedContext[];
  censusSources: Awaited<ReturnType<typeof loadCudyrCensusSources>>;
  nextDayObservations?: CudyrReportInput['observations'];
  /**
   * Optional cross-day movements from live D+1 neighbor dailyRecords (including across month
   * boundaries or edited conforme neighbors), superseding frozen cached movements for those dates.
   */
  nextDayMovements?: readonly CudyrReportMovement[];
  /** Dates whose live movements are supplied in `nextDayMovements` (superseding frozen context). */
  liveNeighborMovementDates?: ReadonlySet<string>;
  /**
   * Already-conforme persisted days supplied as read-only context. Their rows, coverage and
   * exclusions are preserved verbatim while still informing cross-day stages for `targetDates`.
   */
  frozenDays?: readonly CudyrFrozenDayInput[];
  /**
   * Subset of dates allowed to receive freshly computed results. When omitted, all dates in
   * `[input.from, input.to]` are computed.
   */
  targetDates?: ReadonlySet<string>;
}

export interface ProjectCudyrPeriodResult {
  dataset: CudyrReportDataset;
  neonatalContexts: CudyrNeonatalContextMap;
  archiveByDate: Map<string, CudyrArchivedDayCoverage>;
}

export const serializeNeonatalContextsForDate = (
  rows: readonly CudyrReportRow[],
  contexts: CudyrNeonatalContextMap,
  date?: string
): CudyrFrozenDayContext => {
  const neonatalContexts: Record<string, SerializedNeonatalContext> = {};
  const targetDate = date || rows[0]?.date || '';
  const movementMap = new Map<string, CudyrReportMovement>();
  for (const row of rows) {
    const ctx = contexts.get(row.key);
    if (ctx) {
      neonatalContexts[row.key] = {
        isNewborn: ctx.isNewborn,
        ...(ctx.maternalRut ? { maternalRut: ctx.maternalRut } : {}),
        ...(ctx.maternalName ? { maternalName: ctx.maternalName } : {}),
        maternalStructuredNames: ctx.maternalStructuredNames,
        archivedDocuments: [...ctx.archivedDocuments].sort(),
      };
    }
    if (targetDate) {
      for (const movement of row.movements || []) {
        if (movement.censusDate !== targetDate || !movement.clinicalEpisodeId) continue;
        movementMap.set(JSON.stringify(movement), movement);
      }
    }
  }
  const dailyMovements = [...movementMap.values()].sort(
    (a, b) =>
      a.clinicalEpisodeId.localeCompare(b.clinicalEpisodeId) ||
      a.section.localeCompare(b.section) ||
      a.id.localeCompare(b.id)
  );
  return {
    neonatalContexts,
    ...(dailyMovements.length ? { dailyMovements } : {}),
  };
};

const hydrateFrozenNeonatalContexts = (
  frozenDays: readonly CudyrFrozenDayInput[],
  base: CudyrNeonatalContextMap
): CudyrNeonatalContextMap => {
  let merged: Map<string, CudyrNeonatalContext> | null = null;
  for (const day of frozenDays) {
    const entries = day.context?.neonatalContexts;
    if (!entries) continue;
    for (const [key, item] of Object.entries(entries)) {
      if (base.has(key)) continue;
      if (!merged) merged = new Map(base);
      merged.set(key, {
        isNewborn: item.isNewborn,
        ...(item.maternalRut ? { maternalRut: item.maternalRut } : {}),
        ...(item.maternalName ? { maternalName: item.maternalName } : {}),
        maternalStructuredNames: item.maternalStructuredNames || [],
        archivedDocuments: new Set(item.archivedDocuments || []),
      });
    }
  }
  return merged ?? base;
};

/**
 * Single pure CUDYR projection engine shared verbatim between browser client and Cloud Functions.
 * Preserves frozen `conforme` days byte-for-byte while supplying their cross-day clinical context
 * to mutable `targetDates`.
 */
export const projectCudyrPeriod = async ({
  input,
  supplements,
  reviews,
  censusSources,
  nextDayObservations = [],
  nextDayMovements = [],
  liveNeighborMovementDates,
  frozenDays = [],
  targetDates,
}: ProjectCudyrPeriodParams): Promise<ProjectCudyrPeriodResult> => {
  const frozenByDate = new Map(
    frozenDays.filter(day => !targetDates || !targetDates.has(day.date)).map(day => [day.date, day])
  );
  const hasFrozen = frozenByDate.size > 0;

  const reconstructedDays = new Set(
    reviews.flatMap(review => review.reconstructedDays?.map(day => day.date) || [])
  );
  const supplementReports = supplements.map(source => source.report);

  const frozenMovements: CudyrReportMovement[] = hasFrozen
    ? [...frozenByDate.values()]
        .filter(frozen => !liveNeighborMovementDates?.has(frozen.date))
        .flatMap(frozen =>
          frozen.context?.dailyMovements
            ? frozen.context.dailyMovements
            : frozen.rows
                .flatMap(row => row.movements || [])
                .filter(
                  movement => movement.censusDate === frozen.date && movement.clinicalEpisodeId
                )
        )
    : [];
  // R10-05: Include real movements embedded in `nextDayObservations[*].captureContexts` so they
  // reconcile identically to `captures[*].captureContexts` movements across month boundaries!
  const realNextDayObs = nextDayObservations.filter(
    obs => !(obs as { _fromDailyRecord?: boolean })._fromDailyRecord
  );
  const nextDayObsArchiveMovements: CudyrReportMovement[] = realNextDayObs.length
    ? collectCudyrArchiveFacts(realNextDayObs, [])
        .map(fact => fact.movement)
        .filter((m): m is CudyrReportMovement => Boolean(m))
    : [];
  const allExtraMovements = [
    ...(input.extraMovements || []),
    ...frozenMovements,
    ...nextDayMovements,
    ...nextDayObsArchiveMovements,
  ];

  let baseDataset = buildCudyrReport(
    allExtraMovements.length ? { ...input, extraMovements: allExtraMovements } : input
  );
  if (hasFrozen) {
    const frozenRows = [...frozenByDate.values()].flatMap(day => day.rows);
    const frozenExclusions = [...frozenByDate.values()].flatMap(day => day.exclusions || []);
    const mergedCoverageMap = new Map(baseDataset.coverage.map(day => [day.date, day]));
    for (const [date, frozen] of frozenByDate) {
      mergedCoverageMap.set(date, frozen.coverage);
    }
    const mergedCoverage = [...mergedCoverageMap.values()].sort((a, b) =>
      a.date.localeCompare(b.date)
    );
    const mutableRows = baseDataset.rows.filter(row => !frozenByDate.has(row.date));
    const mutableExclusions = (baseDataset.exclusions || []).filter(
      item => !frozenByDate.has(item.date)
    );
    baseDataset = {
      ...baseDataset,
      rows: [...frozenRows, ...mutableRows],
      coverage: mergedCoverage,
      exclusions: [...frozenExclusions, ...mutableExclusions],
    };
  }

  // R8-01 & R9-03: Combine ALL live-read dates (`liveNeighborMovementDates` + `targetDates`) and
  // their authoritative movements (`input.records` + `captureContexts` archive facts on those dates
  // + `nextDayMovements`) so a frozen anchor row NEVER retains a deleted discharge AND NEVER loses
  // a valid historical movement recorded only in `captureContexts`!
  const liveAuthoritativeDates = hasFrozen
    ? new Set<string>([...(liveNeighborMovementDates || []), ...(targetDates || [])])
    : undefined;
  const liveAuthoritativeMovements: CudyrReportMovement[] = hasFrozen
    ? [
        ...input.records.flatMap(record =>
          collectCudyrDailyFacts(record)
            .map(fact => fact.movement)
            .filter((m): m is CudyrReportMovement => Boolean(m))
        ),
        ...collectCudyrArchiveFacts([...input.observations, ...realNextDayObs], input.captures)
          .map(fact => fact.movement)
          .filter((m): m is CudyrReportMovement =>
            Boolean(m && liveAuthoritativeDates?.has(m.censusDate))
          ),
        ...nextDayMovements,
      ]
    : [];

  const withContinuity = applyCudyrCensusContinuity(
    baseDataset,
    reconstructedDays,
    liveAuthoritativeMovements,
    liveAuthoritativeDates
  );
  const baseNeonatal = hydrateFrozenNeonatalContexts(
    [...frozenByDate.values()],
    buildCudyrNeonatalContexts(input)
  );
  const neonatalContexts = extendCudyrNeonatalContextsForContinuity(
    withContinuity.rows,
    baseNeonatal
  );

  const withMonthlySources = applyCudyrMonthlySources(
    withContinuity,
    supplements,
    neonatalContexts,
    nextDayObservations
  );
  const withFirstNight = applyCudyrFirstNightRecovery(
    withMonthlySources,
    supplementReports,
    neonatalContexts,
    liveAuthoritativeMovements,
    liveAuthoritativeDates
  );
  const withVerified = applyCudyrVerifiedContexts(
    withFirstNight,
    supplements,
    reviews,
    nextDayObservations
  );
  const withAbsences = applyCudyrMonthlyAbsenceLinks(withVerified, supplements, neonatalContexts);
  const withCensus = applyCudyrCensusEvidence(withAbsences, censusSources);
  let finalDataset = await applyCudyrCensusApprovals(withCensus, reviews);

  // Compute archival coverage for mutable dates before restoring frozen day archive statuses.
  const computedArchive = cudyrArchiveCoverage(finalDataset, new Date(finalDataset.generatedAt));
  const archiveByDate = new Map<string, CudyrArchivedDayCoverage>(
    computedArchive.map(item => [item.date, item])
  );

  if (hasFrozen) {
    // Hard immutability guarantee: frozen days never change rows, coverage, exclusions, or archive state.
    const mutableRows = finalDataset.rows.filter(row => !frozenByDate.has(row.date));
    const frozenRows = [...frozenByDate.values()].flatMap(day => day.rows);
    const mergedCoverageMap = new Map(finalDataset.coverage.map(day => [day.date, day]));
    const mutableExclusions = (finalDataset.exclusions || []).filter(
      item => !frozenByDate.has(item.date)
    );
    const frozenExclusions = [...frozenByDate.values()].flatMap(day => day.exclusions || []);

    for (const [date, frozen] of frozenByDate) {
      mergedCoverageMap.set(date, frozen.coverage);
      if (frozen.archive) archiveByDate.set(date, frozen.archive);
    }

    finalDataset = {
      ...finalDataset,
      rows: [...frozenRows, ...mutableRows].sort(
        (a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key)
      ),
      coverage: [...mergedCoverageMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
      exclusions: [...frozenExclusions, ...mutableExclusions],
    };
  }

  return {
    dataset: finalDataset,
    neonatalContexts,
    archiveByDate,
  };
};
