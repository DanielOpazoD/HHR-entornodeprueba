import { withCensusConflicts } from '../domain/censusImportDiffFactory';
import { getPreviousDay } from '@/utils/clinicalDayUtils';
import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import type { CensusImportDiff, ConflictEntry } from '../contracts/censusImportDiff';
import type { EgresoLookupResult, EgresoLookupTarget } from '../contracts/egresoLookup';
import type { EgresoReportRow } from '../contracts/egresoReport';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { RayenCensusSnapshot } from '../contracts/rayenSnapshot';
import {
  recoverMissingSnapshotPlacements,
  resolveOccupiedBedTraceabilityChain,
  type PatientFlowReportResult,
} from '../bedTraceabilityResolver';
import { assertPreviousCensusDate } from '../domain/rayenPlanningStop';
import { applyEgresoLookupFallback } from '../domain/applyEgresoLookupFallback';
import { applyEgresoReport } from '../domain/applyEgresoReport';
import { reconstructHistoricalSnapshotAtClose } from '../domain/historicalSnapshotReconstruction';
import { assertHistoricalCensusHasEvidence } from '../domain/historicalCensusSync';
import {
  computePreviousDayEdits,
  verifyPreviousDayAdmissionPlacements,
} from '../domain/previousDayCorrections';
import { planRayenCensusImport } from '../importRayenCensusUseCase';
import { previousCensusContinuityConflicts } from '../domain/previousCensusContinuity';
import { collectEgresoLookupTargets } from './rayenSnapshotLookupTargets';
import {
  scrubInvalidEpisodesFromDiff,
  type InvalidClinicalEpisodeIds,
} from '../domain/invalidClinicalEpisodePolicy';

export interface CapturedRayenStructuralEvidence {
  /** Immutable Ficha Medico capture used throughout this execution. */
  sourceSnapshot: RayenCensusSnapshot;
  egresoRows: readonly EgresoReportRow[];
  reportDate: string;
  isHistoricalDay: boolean;
  /** Episodes marked «paciente no válido», read once from the server for this execution. */
  invalidEpisodeIds: InvalidClinicalEpisodeIds;
}

interface ReplanRayenStructureDependencies {
  dailyRecord: DailyRecordRepositoryPort;
  isAdmin: boolean;
  fetchPatientFlowReport: (encounterId: string) => Promise<PatientFlowReportResult>;
  fetchStatisticalDischarge: (encounterId: string) => Promise<PatientFlowReportResult>;
  lookupEgresos: (targets: EgresoLookupTarget[]) => Promise<EgresoLookupResult[]>;
  measureEvidence?: <T>(operation: () => Promise<T>) => Promise<T>;
}

/** Preserves the D-1 clinical-crib scope after an exact row becomes a report-only egreso. */
const applyPreviousCensusEgresoScope = (
  diff: CensusImportDiff,
  rows: readonly EgresoReportRow[]
): CensusImportDiff => {
  const cribEpisodes = new Set(
    rows
      .filter(row => row.fromClinicalCrib)
      .map(row => row.encounterId?.trim())
      .filter((episode): episode is string => Boolean(episode))
  );
  if (cribEpisodes.size === 0 || !diff.reportEgresos?.length) return diff;
  return {
    ...diff,
    reportEgresos: diff.reportEgresos.map(egreso =>
      egreso.encounterId && cribEpisodes.has(egreso.encounterId)
        ? { ...egreso, fromClinicalCrib: true }
        : egreso
    ),
  };
};

const appendConflicts = (
  diff: CensusImportDiff,
  conflicts: readonly ConflictEntry[]
): CensusImportDiff => {
  if (conflicts.length === 0) return diff;
  const conflictKey = (conflict: ConflictEntry): string =>
    [
      conflict.code ?? '',
      conflict.continuityKey ?? '',
      conflict.bedId ?? '',
      conflict.source?.encounterId ??
        conflict.blockedAdmission?.patient.clinicalEpisodeId ??
        conflict.blockedAdmission?.source?.encounterId ??
        conflict.blockedMove?.source.encounterId ??
        '',
      conflict.reason,
    ].join('|');
  const known = new Set(diff.conflicts.map(conflictKey));
  const nextConflicts = [...diff.conflicts];
  for (const conflict of conflicts) {
    const key = conflictKey(conflict);
    if (known.has(key)) continue;
    known.add(key);
    nextConflicts.push(conflict);
  }
  return withCensusConflicts(diff, nextConflicts);
};

/**
 * Rebuilds a structural diff against a fresh HHR revision without recapturing Rayen.
 * Every retry consumes the same immutable evidence bundle gathered by the original execution.
 */
export const replanRayenStructure = async (
  record: DailyRecord,
  evidence: CapturedRayenStructuralEvidence,
  dependencies: ReplanRayenStructureDependencies,
  initialDiff?: CensusImportDiff
): Promise<CensusImportDiff> => {
  const measure = dependencies.measureEvidence ?? (async operation => operation());
  const { invalidEpisodeIds } = evidence;
  let evidenceSnapshot = evidence.sourceSnapshot;
  let lookupResults: EgresoLookupResult[] = [];
  let diff: CensusImportDiff;

  if (evidence.isHistoricalDay) {
    const reconstruction = await measure(() =>
      reconstructHistoricalSnapshotAtClose(
        evidence.reportDate,
        evidence.sourceSnapshot,
        record,
        [...evidence.egresoRows],
        {
          fetchReport: dependencies.fetchPatientFlowReport,
          lookupEgresos: dependencies.lookupEgresos,
          fetchDischargeReport: dependencies.fetchStatisticalDischarge,
        }
      )
    );
    evidenceSnapshot = reconstruction.snapshot;
    diff = planRayenCensusImport({
      current: record,
      snapshot: evidenceSnapshot,
      invalidEpisodeIds,
    }).diff;
    diff = appendConflicts(diff, reconstruction.conflicts);
  } else {
    // Only the initial preview can reuse D-1 investigation of this exact revision.
    diff =
      initialDiff ??
      applyEgresoReport(
        planRayenCensusImport({ current: record, snapshot: evidenceSnapshot, invalidEpisodeIds })
          .diff,
        [...evidence.egresoRows],
        record
      );
    const targets = collectEgresoLookupTargets(diff);
    if (targets.length) lookupResults = await measure(() => dependencies.lookupEgresos(targets));
    const recovered = await measure(() =>
      recoverMissingSnapshotPlacements(
        record,
        evidenceSnapshot,
        diff,
        lookupResults,
        { fetchReport: dependencies.fetchPatientFlowReport },
        snapshot => planRayenCensusImport({ current: record, snapshot, invalidEpisodeIds }).diff
      )
    );
    const traceability = await measure(() =>
      resolveOccupiedBedTraceabilityChain(
        record,
        recovered.snapshot,
        recovered.diff,
        { fetchReport: dependencies.fetchPatientFlowReport },
        snapshot => planRayenCensusImport({ current: record, snapshot, invalidEpisodeIds }).diff
      )
    );
    evidenceSnapshot = traceability.snapshot;
    diff = traceability.diff;
  }

  diff = applyEgresoReport(diff, [...evidence.egresoRows], record);
  const lookupTargets = collectEgresoLookupTargets(diff, lookupResults);
  if (lookupTargets.length > 0) {
    lookupResults = [
      ...lookupResults,
      ...(await measure(() => dependencies.lookupEgresos(lookupTargets))),
    ];
  }
  if (lookupResults.length > 0) {
    diff = applyEgresoLookupFallback(diff, lookupResults, record);
  }
  diff = applyPreviousCensusEgresoScope(diff, evidence.egresoRows);
  // Before any previous-day planning, so no correction is ever derived from a marked episode.
  diff = scrubInvalidEpisodesFromDiff(diff, invalidEpisodeIds);
  // One authoritative read per day and plan. Failed optional reads can be retried.
  // A new revision or a write always starts with a fresh read.
  const { dailyRecord } = dependencies;
  const days = new Map<string, Promise<DailyRecord | null>>();
  const getAuthoritativeForDate = (day: string) => {
    const found = days.get(day);
    if (found) return found;
    const pending = dailyRecord.getAuthoritativeForDate(day).catch(error => {
      days.delete(day);
      throw error;
    });
    days.set(day, pending);
    return pending;
  };
  diff = await measure(() =>
    verifyPreviousDayAdmissionPlacements(diff, evidence.reportDate, {
      fetchReport: dependencies.fetchPatientFlowReport,
      loadHistoricalRecord: getAuthoritativeForDate,
      snapshot: evidenceSnapshot,
      currentRecord: record,
    })
  );
  const previousDate = getPreviousDay(evidence.reportDate);
  const [previousRecord, previousDayPlan] = await measure(() =>
    Promise.all([
      getAuthoritativeForDate(previousDate),
      computePreviousDayEdits(
        {
          getAuthoritativeForDate,
          getLocalForDateWithMeta: day => dailyRecord.getLocalForDateWithMeta(day),
        },
        diff,
        evidence.reportDate,
        dependencies.isAdmin
      ),
    ])
  );
  assertPreviousCensusDate(previousDate, previousRecord);
  if (previousRecord) {
    diff = scrubInvalidEpisodesFromDiff(
      appendConflicts(diff, previousCensusContinuityConflicts(previousRecord, record, diff)),
      invalidEpisodeIds
    );
  }
  if (evidence.isHistoricalDay) {
    // Keep actionable continuity conflicts from the prior HHR day before rejecting a wholly
    // unsupported empty bootstrap. Both paths remain unresolved, rather than certifying zero.
    assertHistoricalCensusHasEvidence(
      record,
      { snapshot: evidenceSnapshot, conflicts: diff.conflicts },
      evidence.egresoRows
    );
  }
  const planned = {
    ...diff,
    reportEgresos: previousDayPlan.reportEgresos,
    discharges: diff.discharges.map(entry => {
      const recorded = previousDayPlan.recordedDischarges?.find(
        item =>
          item.bedId === entry.bedId &&
          item.encounterId === entry.encounterId &&
          item.correctedDay === entry.correctedDay
      );
      return {
        ...entry,
        status: recorded?.status ?? entry.status,
        historicalMovementRecorded: Boolean(recorded),
      };
    }),
  };
  return previousDayPlan.edits.length > 0
    ? { ...planned, previousDayEdits: previousDayPlan.edits }
    : planned;
};
