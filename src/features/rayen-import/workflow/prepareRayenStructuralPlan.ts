import { recoverPreviousCensusDischarges } from '../domain/recoverPreviousCensusDischarges';
import { applyEgresoReport } from '../domain/applyEgresoReport';
import { planRayenCensusImport } from '../importRayenCensusUseCase';
import { previousCensusEgresoCandidates } from '../domain/previousCensusEgresoCandidates';
import { normalizeRut } from '@/utils/rutUtils';
import {
  hasRecordedMovement,
  indexReportOccupancy,
  findOccupiedBed,
  findOccupiedClinicalCrib,
} from '../domain/egresoReportPolicy';
import { enrichReportOnlyDischarges } from '../domain/enrichReportOnlyDischarges';
import { getPreviousDay } from '@/utils/clinicalDayUtils';
import type { CensusImportDiff } from '../contracts/censusImportDiff';
import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { RayenCensusSnapshot, RayenSyncBundle } from '../contracts/rayenSnapshot';
import { createRayenSnapshotEvidenceClient } from './rayenSnapshotEvidenceClient';
import {
  replanRayenStructure,
  resolveRayenSnapshotReference,
  type CapturedRayenStructuralEvidence,
} from './replanRayenStructure';
import { assertPreviousCensusDate } from '../domain/rayenPlanningStop';
import {
  excludeInvalidEpisodeRows,
  excludeInvalidEpisodesFromSnapshot,
  type InvalidClinicalEpisodeIds,
} from '../domain/invalidClinicalEpisodePolicy';

interface EvidenceCounters {
  requests: number;
  cacheHits: number;
  timeouts: number;
}

interface PrepareRayenStructuralPlanInput {
  baseRecord: DailyRecord;
  planningSnapshot: RayenCensusSnapshot;
  bundle: RayenSyncBundle;
  isHistoricalDay: boolean;
  reportDate: string;
  dailyRecord: DailyRecordRepositoryPort;
  isAdmin: boolean;
  counters: EvidenceCounters;
  measureEvidence: <T>(operation: () => Promise<T>) => Promise<T>;
  /** Episodes marked «paciente no válido», read from the server before planning. */
  invalidEpisodeIds: InvalidClinicalEpisodeIds;
  /** Initial evidence only. A null result is a completed read, never a reason to read again. */
  previousCensus?: DailyRecord | null;
  /** Test seam for the browser bridge; production always creates the live client. */
  evidenceClient?: ReturnType<typeof createRayenSnapshotEvidenceClient>;
  /** Test seam for PDF layouts; production uses the real PDF.js extractor. */
  extractStatisticalText?: (buffer: ArrayBuffer) => Promise<string>;
}

/** Captures the immutable evidence used by every CAS replan in one execution. */
export const prepareRayenStructuralPlan = async ({
  baseRecord,
  planningSnapshot: capturedSnapshot,
  bundle,
  isHistoricalDay,
  reportDate,
  dailyRecord,
  isAdmin,
  counters,
  measureEvidence,
  invalidEpisodeIds,
  previousCensus,
  evidenceClient,
  extractStatisticalText,
}: PrepareRayenStructuralPlanInput) => {
  const previousDate = getPreviousDay(reportDate);
  const previous = isHistoricalDay
    ? null
    : previousCensus === undefined
      ? await measureEvidence(() => dailyRecord.getAuthoritativeForDate(previousDate))
      : previousCensus;
  assertPreviousCensusDate(previousDate, previous);
  const planningSnapshot = excludeInvalidEpisodesFromSnapshot(capturedSnapshot, invalidEpisodeIds);
  const reportRows = excludeInvalidEpisodeRows(bundle.egresoRows, invalidEpisodeIds);
  const {
    fetchPatientFlowReport,
    fetchStatisticalDischarge,
    lookupEgresos,
    lookupHospitalizations,
  } =
    evidenceClient ??
    createRayenSnapshotEvidenceClient(isHistoricalDay, counters, bundle.completedAt);
  const { occupied, occupiedCribs } = indexReportOccupancy(baseRecord);
  const previousCensusCandidates = excludeInvalidEpisodeRows(
    [
      ...new Map(
        [
          ...previousCensusEgresoCandidates(previous, reportRows, reportDate),
          ...previousCensusEgresoCandidates(baseRecord, reportRows, reportDate, isHistoricalDay),
        ].map(candidate => [
          [candidate.encounterId, candidate.dischargeDay, candidate.patientName].join('|'),
          candidate,
        ])
      ).values(),
    ],
    invalidEpisodeIds
  );
  const enrichedRows = await measureEvidence(() =>
    enrichReportOnlyDischarges(reportRows, reportDate, {
      fetchStatisticalDischarge,
      lookupEgresos,
      previousCensusCandidates,
      allReportDays: isHistoricalDay,
      lookupHospitalizations,
      extractText: extractStatisticalText,
      alreadyApplied: (row, exactCandidate) => {
        // Reconstruction still needs the exact episode even when its movement is already filed.
        if (isHistoricalDay) return false;
        const run = normalizeRut(row.run);
        const episode = row.encounterId || exactCandidate?.encounterId;
        // A recorded RUN alone cannot identify the bulk row's hospitalization. Complete its
        // episode from Eloísa before reconstruction, including when HHR already has an alta.
        if (!run || !episode || !hasRecordedMovement(baseRecord, run, episode)) return false;
        return (
          !findOccupiedBed(occupied, row.run, episode ?? '') &&
          !findOccupiedClinicalCrib(occupiedCribs, row.run, episode ?? '')
        );
      },
    })
  );

  // Enrichment can attach a marked episode to a report row that arrived without one.
  let egresoRows = excludeInvalidEpisodeRows(enrichedRows, invalidEpisodeIds);
  let initialDiff: CensusImportDiff | undefined;
  if (previous) {
    const { diff } = planRayenCensusImport({
      current: baseRecord,
      snapshot: planningSnapshot,
      reference: resolveRayenSnapshotReference(planningSnapshot),
      invalidEpisodeIds,
    });
    const preliminary = applyEgresoReport(diff, egresoRows, baseRecord);
    const recovered = await measureEvidence(() =>
      recoverPreviousCensusDischarges(
        previous,
        baseRecord,
        preliminary,
        planningSnapshot,
        lookupEgresos,
        { fetchStatisticalDischarge, extractText: extractStatisticalText }
      )
    );
    const additionalRows = excludeInvalidEpisodeRows(recovered, invalidEpisodeIds);
    initialDiff = preliminary;
    if (additionalRows.length) {
      // Resolve competing reports together against the original bed plan.
      egresoRows = [...egresoRows, ...additionalRows];
      initialDiff = applyEgresoReport(diff, egresoRows, baseRecord);
    }
  }

  const capturedEvidence: CapturedRayenStructuralEvidence = {
    sourceSnapshot: planningSnapshot,
    egresoRows,
    reportDate,
    isHistoricalDay,
    invalidEpisodeIds,
  };
  const dependencies = {
    dailyRecord,
    isAdmin,
    fetchPatientFlowReport,
    fetchStatisticalDischarge,
    lookupEgresos,
    measureEvidence,
  };
  const initial = isHistoricalDay ? undefined : { previous, diff: initialDiff };
  return {
    diff: await replanRayenStructure(baseRecord, capturedEvidence, dependencies, initial),
    replanDiff: (record: DailyRecord) =>
      replanRayenStructure(record, capturedEvidence, dependencies),
  };
};
