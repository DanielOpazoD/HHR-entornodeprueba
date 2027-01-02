import { occupancyKey, isReviewableDeviceIssue } from './rayenRecoveryCases';
import {
  needsClinicalRead,
  type ClinicalReadSelection,
  type ClinicalReadSource,
} from '../contracts/clinicalReadSelection';
import type { ClinicalFillError, ClinicalFillSummary } from '../contracts/clinicalFillContracts';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { ClinicalRetryToken, ClinicalStageResult } from '../contracts/clinicalStageResult';
import type { ConfirmedRayenCensusHandoff } from '../workflow/rayenCensusPersistenceGuard';
import {
  MAX_RAYEN_STRUCTURAL_REVIEW_ISSUES,
  type RayenSyncStructuralReviewEvidence,
} from '@/types/domain/rayenSync';
import { collectClinicalFillCandidates } from './clinicalFillCandidates';
import { mergeRayenSyncPerformance } from './rayenSyncPerformance';

const readsForIssue = (
  source: ClinicalFillError['source']
): readonly ClinicalReadSource[] | undefined => {
  switch (source) {
    case 'devices':
      return ['devices'];
    case 'vitals':
      return ['history', 'forms'];
    case 'scales':
      return ['history', 'forms'];
    case 'staffing':
      return ['history'];
    case 'cudyr':
    case 'bed_history':
      return ['cudyr'];
    default:
      return undefined;
  }
};

/** Unknown or persistence failures require full evidence; never infer reads from error text. */
const selectClinicalRetryReads = (
  candidates: readonly { bedId: string; patient: { clinicalEpisodeId?: string } }[],
  errors: readonly ClinicalFillError[]
): ClinicalReadSelection | undefined => {
  if (
    !errors.length ||
    errors.some(
      error =>
        error.bedId === '*' &&
        error.source !== 'cudyr' &&
        error.source !== 'bed_history' &&
        error.source !== 'staffing'
    )
  ) {
    return undefined;
  }
  const selection: Record<string, readonly ClinicalReadSource[]> = {};
  for (const { bedId, patient } of candidates) {
    const episodeId = patient.clinicalEpisodeId;
    if (!episodeId) continue;
    const relevant = errors.filter(
      error =>
        error.bedId === '*' ||
        (error.clinicalEpisodeId ? error.clinicalEpisodeId === episodeId : error.bedId === bedId)
    );
    const reads = relevant.map(error => readsForIssue(error.source));
    if (!reads.length || reads.some(value => !value)) continue;
    selection[episodeId] = [...new Set(reads.flatMap(value => value ?? []))];
  }
  return Object.keys(selection).length ? selection : undefined;
};

export const buildClinicalRetryToken = (
  source: DailyRecord | ConfirmedRayenCensusHandoff,
  record: DailyRecord,
  allowedClinicalEpisodeIds: readonly string[] | undefined,
  failedEpisodeIds?: ReadonlySet<string>,
  previousSummary?: ClinicalFillSummary,
  completionFailed = false,
  clinicalCohortEpisodeIds = allowedClinicalEpisodeIds,
  historicalCudyrEpisodeIds: readonly string[] = []
): ClinicalRetryToken => {
  const candidates = collectClinicalFillCandidates(record, allowedClinicalEpisodeIds);
  let pending = candidates.filter(
    ({ patient }) => !failedEpisodeIds || failedEpisodeIds.has(patient.clinicalEpisodeId!)
  );
  let pendingReads =
    !completionFailed && previousSummary
      ? selectClinicalRetryReads(candidates, previousSummary.errors)
      : undefined;
  if (
    previousSummary &&
    pending.some(({ patient }) =>
      needsClinicalRead(pendingReads, patient.clinicalEpisodeId!, 'history')
    )
  ) {
    const cohort = collectClinicalFillCandidates(record, clinicalCohortEpisodeIds);
    const pendingIds = new Set(pending.map(({ patient }) => patient.clinicalEpisodeId));
    // Staffing is inferred for the entire confirmed census. Recover its history cohort,
    // while other successful sources remain omitted for these additional episodes.
    const expandedReads = { ...pendingReads };
    for (const { patient } of cohort) {
      if (!completionFailed && !pendingIds.has(patient.clinicalEpisodeId)) {
        expandedReads[patient.clinicalEpisodeId!] = ['history'];
      }
    }
    pending = cohort;
    pendingReads = Object.keys(expandedReads).length ? expandedReads : undefined;
  }
  return {
    type: 'clinical_retry',
    source,
    pendingClinicalEpisodeIds: [
      ...new Set(pending.map(candidate => candidate.patient.clinicalEpisodeId!)),
    ],
    ...(historicalCudyrEpisodeIds.length
      ? {
          pendingHistoricalCudyrEpisodeIds: historicalCudyrEpisodeIds.filter(
            id => !failedEpisodeIds || failedEpisodeIds.has(id)
          ),
        }
      : {}),
    ...(previousSummary ? { previousSummary } : {}),
    ...(pendingReads ? { pendingReads } : {}),
  };
};

export const addClinicalIncrementalMetrics = (
  previous: ClinicalFillSummary['incremental'],
  current: ClinicalFillSummary['incremental']
): ClinicalFillSummary['incremental'] => {
  if (!previous) return current;
  if (!current) return previous;
  return {
    received: previous.received + current.received,
    newFacts: previous.newFacts + current.newFacts,
    duplicates: previous.duplicates + current.duplicates,
    corrections: previous.corrections + current.corrections,
    patientWrites: previous.patientWrites + current.patientWrites,
    historySnapshots: previous.historySnapshots + current.historySnapshots,
    clinicalTargets: (previous.clinicalTargets ?? 0) + (current.clinicalTargets ?? 0),
    checkpointOnlyTargets:
      (previous.checkpointOnlyTargets ?? 0) + (current.checkpointOnlyTargets ?? 0),
    batch: current.batch ?? previous.batch,
  };
};

export const mergeClinicalRetrySummary = (
  previous: ClinicalFillSummary | undefined,
  current: ClinicalFillSummary,
  retriedBedIds: ReadonlySet<string>,
  retriedEpisodeIds: ReadonlySet<string>
): ClinicalFillSummary => {
  if (!previous) return current;
  const retainedErrors = previous.errors.filter(
    error =>
      error.bedId !== '*' &&
      !(error.clinicalEpisodeId
        ? retriedEpisodeIds.has(error.clinicalEpisodeId)
        : retriedBedIds.has(error.bedId))
  );
  return {
    total: previous.total,
    // A retry can repeat targets whose clinical write succeeded but whose audit
    // completion did not. Coverage is bounded by the original run population.
    patched: Math.min(previous.total, previous.patched + current.patched),
    errors: [...retainedErrors, ...current.errors],
    staffingProposal: current.staffingProposal ?? previous.staffingProposal,
    incremental: addClinicalIncrementalMetrics(previous.incremental, current.incremental),
    performance: mergeRayenSyncPerformance(previous.performance, current.performance),
  };
};

export const buildStructuralReviewEvidence = (
  handoff: ConfirmedRayenCensusHandoff | null
): RayenSyncStructuralReviewEvidence | undefined => {
  if (!handoff) return undefined;
  const issues = handoff.isolatedConflicts
    .slice(0, MAX_RAYEN_STRUCTURAL_REVIEW_ISSUES)
    .map(conflict => ({
      bedId: conflict.bedId,
      ...(conflict.bedId &&
      handoff.record.beds[conflict.bedId]?.clinicalEpisodeId &&
      !conflict.caseContext?.isClinicalCrib
        ? { occupancyKey: occupancyKey(handoff.record.beds[conflict.bedId]!) }
        : {}),
      reason: conflict.code ?? ('unclassified' as const),
      ...(conflict.diagnostic
        ? {
            diagnostic: {
              ...conflict.diagnostic,
              censusDate: conflict.caseContext?.censusDate ?? handoff.selectedDate,
            },
          }
        : {}),
      ...(conflict.caseContext
        ? {
            caseContext: {
              patientName: conflict.caseContext.patientName,
              censusDate: conflict.caseContext.censusDate,
              bedId: conflict.caseContext.bedId,
              isClinicalCrib: conflict.caseContext.isClinicalCrib === true,
            },
          }
        : {}),
    }));
  const movementChecks = handoff.movementChecks
    ?.slice(0, MAX_RAYEN_STRUCTURAL_REVIEW_ISSUES)
    .flatMap(({ bedId, encounterId, reportedBedId }) => {
      const patient = handoff.record.beds[bedId];
      return patient?.clinicalEpisodeId === encounterId
        ? [
            {
              bedId,
              occupancyKey: occupancyKey(patient),
              ...(reportedBedId ? { reportedBedId } : {}),
            },
          ]
        : [];
    });
  const deferredHistoricalAdmissionBedIds = handoff.deferredHistoricalAdmissionBedIds?.slice(
    0,
    MAX_RAYEN_STRUCTURAL_REVIEW_ISSUES
  );
  return {
    structureConfirmed: true,
    snapshotComplete: handoff.snapshotComplete === true,
    historicalCorrectionsPending: handoff.historicalCorrectionsPending === true,
    historicalCorrectionsRequireFreshCapture:
      handoff.historicalCorrectionsRequireFreshCapture === true,
    isolatedConflicts: handoff.isolatedConflicts.length,
    ...(movementChecks?.length ? { movementChecks } : {}),
    ...(deferredHistoricalAdmissionBedIds?.length ? { deferredHistoricalAdmissionBedIds } : {}),
    ...(issues.length > 0 ? { issues } : {}),
  };
};

export const resolveClinicalStageResult = (
  source: DailyRecord | ConfirmedRayenCensusHandoff,
  record: DailyRecord,
  allowedClinicalEpisodeIds: readonly string[] | undefined,
  summary: ClinicalFillSummary,
  completionFailed: boolean,
  clinicalCohortEpisodeIds?: readonly string[],
  historicalCudyrEpisodeIds: readonly string[] = []
): ClinicalStageResult => {
  if (summary.errors.length === 0 && !completionFailed) return { status: 'complete' };
  const hasRetryableCudyrOutage = summary.errors.some(
    error => error.bedId === '*' && (error.source === 'cudyr' || error.source === 'bed_history')
  );
  const hasGlobalFailure = completionFailed || summary.errors.some(error => error.bedId === '*');
  const hasTerminalGlobalFailure =
    completionFailed ||
    summary.errors.some(
      error => error.bedId === '*' && error.source !== 'cudyr' && error.source !== 'bed_history'
    );
  const eligibleCandidates = collectClinicalFillCandidates(record, allowedClinicalEpisodeIds);
  const eligibleEpisodeIds = new Set(
    eligibleCandidates.flatMap(candidate =>
      candidate.patient.clinicalEpisodeId ? [candidate.patient.clinicalEpisodeId] : []
    )
  );
  historicalCudyrEpisodeIds.forEach(id => eligibleEpisodeIds.add(id));
  const failedEpisodeIds = new Set(
    summary.errors.flatMap(error =>
      error.clinicalEpisodeId && eligibleEpisodeIds.has(error.clinicalEpisodeId)
        ? [error.clinicalEpisodeId]
        : []
    )
  );
  const unscopedFailedBedIds = new Set(
    summary.errors.flatMap(error =>
      !error.clinicalEpisodeId && error.bedId !== '*' ? [error.bedId] : []
    )
  );
  for (const candidate of eligibleCandidates) {
    if (unscopedFailedBedIds.has(candidate.bedId) && candidate.patient.clinicalEpisodeId) {
      failedEpisodeIds.add(candidate.patient.clinicalEpisodeId);
    }
  }
  const retryRequest = buildClinicalRetryToken(
    source,
    record,
    allowedClinicalEpisodeIds,
    hasGlobalFailure ? undefined : failedEpisodeIds,
    summary,
    completionFailed,
    clinicalCohortEpisodeIds,
    historicalCudyrEpisodeIds
  );
  // With one patient (or a device-only retry), a discrepancy still has a
  // manual resolution. A failed stage would hide Resolver for the entire run.
  const onlyDeviceReviews =
    !hasGlobalFailure &&
    summary.errors.every(
      error =>
        !!error.clinicalEpisodeId &&
        eligibleEpisodeIds.has(error.clinicalEpisodeId) &&
        isReviewableDeviceIssue(error)
    );
  const hasCompletedTargets =
    onlyDeviceReviews ||
    summary.patched > 0 ||
    completionFailed ||
    (hasRetryableCudyrOutage && !hasTerminalGlobalFailure) ||
    (!hasGlobalFailure && failedEpisodeIds.size < eligibleEpisodeIds.size);
  return hasCompletedTargets
    ? { status: 'partial', retry: retryRequest }
    : { status: 'failed', retry: retryRequest };
};
