import {
  guardAuthoringSession,
  type AuthoringSessionGuard,
} from '@/services/session/authoringSession';
import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import type { ApplyResult } from '../domain/applyCensusImportDiff';
import type { RayenSyncRun } from '../domain/rayenSyncHistory';
import type { CensusImportDiff } from '../contracts/censusImportDiff';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { getRayenImportErrorMessage } from './rayenImportState';
import { toIsoReportDate } from './reportDateHelpers';
import { ConcurrencyError } from '@/services/storage/firestore/firestoreWriteSupport';
import { arePatchValuesDeepEqual } from '@/utils/patchValueEquality';

const isVersionConflict = (error: unknown): boolean =>
  (error instanceof Error && error.name === 'ConcurrencyError') ||
  /actualizó hace un momento|modificado por otro usuario|cambió mientras se preparaba/i.test(
    getRayenImportErrorMessage(error)
  );

const MAX_FRESH_RECORD_RETRIES = 2;

// A CAS retry reuses the captured evidence. Even when its proposed move or
// discharge looks identical, it must not undo a more recent manual answer.
function hasNewDecision(base: DailyRecord, fresh: DailyRecord, diff: CensusImportDiff) {
  const beds = new Set([
    ...(diff.moves ?? []).flatMap(move => [move.fromBedId, move.toBedId]),
    ...(diff.discharges ?? []).map(exit => exit.bedId),
    ...(diff.admissions ?? []).map(entry => entry.bedId),
    ...(diff.updates ?? []).map(entry => entry.bedId),
  ]);
  return [...beds].some(bed => {
    const before = base.beds?.[bed];
    const after = fresh.beds?.[bed];
    return (['identityReview', 'bedReview', 'dischargeReview'] as const).some(field => {
      const answer = after?.[field];
      return (
        !!answer && answer.episode === after?.clinicalEpisodeId && answer.at !== before?.[field]?.at
      );
    });
  });
}

const comparableStructuralPlan = (diff: CensusImportDiff) => ({
  neonatalSourceChanges: diff.neonatalSourceChanges ?? [],
  neonatalPlacementReviews: diff.neonatalPlacementReviews ?? [],
  maternalDischargeReviews: diff.maternalDischargeReviews ?? [],
  admissions: diff.admissions,
  updates: diff.updates,
  moves: diff.moves,
  discharges: diff.discharges,
  pendingAdministrativeDischarges: diff.pendingAdministrativeDischarges,
  conflicts: diff.conflicts,
  activeClinicalCribs: diff.activeClinicalCribs,
  reportEgresos: diff.reportEgresos,
  clinicalCribDischargeRepairs: diff.clinicalCribDischargeRepairs ?? [],
  previousDayEdits: diff.previousDayEdits,
  previousDayAdmissionCandidates: diff.previousDayAdmissionCandidates,
  deferredHistoricalAdmissionBedIds: diff.deferredHistoricalAdmissionBedIds,
  confirmedCmaConversionBedIds: diff.confirmedCmaConversionBedIds ?? [],
  confirmedNeonatalHospitalizations: diff.confirmedNeonatalHospitalizations ?? [],
});

export const areRayenStructuralPlansEquivalent = (
  left: CensusImportDiff,
  right: CensusImportDiff
): boolean =>
  arePatchValuesDeepEqual(comparableStructuralPlan(left), comparableStructuralPlan(right));

/** Signals that a CAS replan changed what the operator had reviewed. */
export class RayenStructuralPlanChangedError extends Error {
  readonly freshRecord: DailyRecord;
  readonly replannedDiff: CensusImportDiff;

  constructor(freshRecord: DailyRecord, replannedDiff: CensusImportDiff) {
    super(
      'El censo cambió durante la confirmación. HHR recalculó la propuesta; revísala antes de aplicarla.'
    );
    this.name = 'RayenStructuralPlanChangedError';
    this.freshRecord = freshRecord;
    this.replannedDiff = replannedDiff;
  }
}

export const isRayenStructuralPlanChangedError = (
  error: unknown
): error is RayenStructuralPlanChangedError => error instanceof RayenStructuralPlanChangedError;

export const hasSkippedPreviousDayCorrections = (
  diff: CensusImportDiff,
  applyPreviousDays: boolean
): boolean => {
  const previousDayEdits = (diff.previousDayEdits ?? []).filter(
    edit => !edit.automaticNightAdmission
  );
  return (
    previousDayEdits.length > 0 &&
    (!applyPreviousDays ||
      previousDayEdits.some(
        edit => !edit.recordExists || !edit.withinEditingWindow || edit.isSigned
      ))
  );
};

export type ConfirmedRayenImportResult<TApplyResult extends ApplyResult> = TApplyResult & {
  appliedDiff: CensusImportDiff;
  historicalCorrectionsPending: boolean;
};

/**
 * The selected day is already authoritative, but a non-durable cross-day correction was rejected.
 * Callers may continue clinical enrichment from `committedResult`; the historical change itself
 * must be rebuilt from a fresh capture and must never be described as queued or replayable.
 */
export class RayenHistoricalCorrectionAfterCommitError extends Error {
  readonly committedResult: ConfirmedRayenImportResult<ApplyResult>;

  constructor(committedResult: ConfirmedRayenImportResult<ApplyResult>, cause: unknown) {
    super(
      'El censo del día seleccionado quedó confirmado; una corrección histórica todavía no se guardó. Vuelve a sincronizar para recalcular esa corrección.',
      cause === undefined ? undefined : { cause }
    );
    this.name = 'RayenHistoricalCorrectionAfterCommitError';
    this.committedResult = committedResult;
  }
}

export const committedRayenImportResultFromError = <TApplyResult extends ApplyResult>(
  error: unknown
): ConfirmedRayenImportResult<TApplyResult> | null =>
  error instanceof RayenHistoricalCorrectionAfterCommitError
    ? (error.committedResult as ConfirmedRayenImportResult<TApplyResult>)
    : null;

export const applyConfirmedRayenImport = async <TApplyResult extends ApplyResult>({
  session = guardAuthoringSession(),
  applyPreviousDays,
  base,
  diff,
  dailyRecord,
  isAdmin,
  ensureRun,
  applyDiff,
  finalizeHistoricalDischarges,
  getFreshRecord,
  replanDiff,
  clinicalDay,
  createId,
  onRetry,
}: {
  session?: AuthoringSessionGuard;
  applyPreviousDays: boolean;
  base: DailyRecord;
  diff: CensusImportDiff;
  dailyRecord: DailyRecordRepositoryPort;
  isAdmin: boolean;
  ensureRun: () => RayenSyncRun;
  applyDiff: (
    record: DailyRecord,
    diff: CensusImportDiff,
    clinicalDay?: string
  ) => Promise<TApplyResult>;
  finalizeHistoricalDischarges?: (result: TApplyResult) => Promise<TApplyResult>;
  getFreshRecord: () => Promise<DailyRecord | null | undefined>;
  /** Rebuilds the structural plan against a fresh revision using the already captured evidence. */
  replanDiff: (record: DailyRecord) => Promise<CensusImportDiff>;
  clinicalDay?: string;
  createId: () => string;
  onRetry?: () => void;
}): Promise<ConfirmedRayenImportResult<TApplyResult>> => {
  let candidate = base;
  let candidateDiff = diff;
  let lastConflict: unknown;
  let appliedResult: TApplyResult | undefined;
  for (let attempt = 0; attempt <= MAX_FRESH_RECORD_RETRIES; attempt += 1) {
    try {
      session.check();
      appliedResult = await applyDiff(candidate, candidateDiff, clinicalDay);
      break;
    } catch (error) {
      if (!isVersionConflict(error)) throw error;
      lastConflict = error;
      if (attempt === MAX_FRESH_RECORD_RETRIES) break;
      onRetry?.();
      session.check();
      const fresh = await getFreshRecord();
      session.check();
      if (!fresh) throw error;
      if (hasNewDecision(candidate, fresh, candidateDiff))
        throw new ConcurrencyError(
          'El equipo confirmó una decisión durante la sincronización. Vuelve a sincronizar para usar los datos actuales.'
        );
      const replannedDiff = await replanDiff(fresh);
      session.check();
      if (!areRayenStructuralPlansEquivalent(candidateDiff, replannedDiff)) {
        throw new RayenStructuralPlanChangedError(fresh, replannedDiff);
      }
      candidate = fresh;
      candidateDiff = replannedDiff;
    }
  }

  if (!appliedResult) {
    const exhausted = new ConcurrencyError(
      'Otra actualización modificó este censo de HHR mientras se confirmaba. HHR recargó y recalculó la propuesta, y la dejó sin guardar para no sobrescribir esos cambios. Vuelve a sincronizar.'
    );
    if (lastConflict !== undefined) exhausted.cause = lastConflict;
    throw exhausted;
  }

  // Once historical discharges are confirmed on their prior day and cleared from the selected day,
  // apply any replacement admissions/moves that had been held back behind those historical beds.
  const applyDeferredHistoricalDependents = async (
    current: TApplyResult,
    deferredCount: number
  ): Promise<TApplyResult> => {
    if (deferredCount <= 0) return current;
    session.check();
    const followUpDiff = await replanDiff(current.record);
    session.check();
    const hasWork =
      followUpDiff.admissions.length > 0 ||
      followUpDiff.moves.length > 0 ||
      followUpDiff.updates.length > 0;
    if (!hasWork) return current;
    const followUpWithCumulativeSummary: CensusImportDiff = {
      ...followUpDiff,
      summary: {
        ...followUpDiff.summary,
        admissions: Math.max(candidateDiff.summary.admissions, followUpDiff.summary.admissions),
        updates: Math.max(candidateDiff.summary.updates, followUpDiff.summary.updates),
        moves: Math.max(candidateDiff.summary.moves, followUpDiff.summary.moves),
        discharges: Math.max(candidateDiff.summary.discharges, followUpDiff.summary.discharges),
        unchanged: candidateDiff.summary.unchanged,
      },
    };
    const followUp = await applyDiff(current.record, followUpWithCumulativeSummary, clinicalDay);
    return {
      ...followUp,
      applied: {
        admissions: current.applied.admissions + followUp.applied.admissions,
        updates: current.applied.updates + followUp.applied.updates,
        moves: current.applied.moves + followUp.applied.moves,
        discharges: current.applied.discharges + followUp.applied.discharges,
      },
      skipped: [...current.skipped, ...followUp.skipped],
    };
  };

  // Historical edits must correspond to the structural plan that actually won the CAS. Running
  // them before the selected-day save can persist an obsolete plan and a later replan can then be
  // reported as applied even though its historical changes never ran.
  let historicalCorrectionsPending = false;
  const historicalDiff = applyPreviousDays
    ? candidateDiff
    : {
        ...candidateDiff,
        previousDayEdits: candidateDiff.previousDayEdits?.filter(
          edit => edit.automaticNightAdmission
        ),
      };
  const writesPreviousDays = applyPreviousDays || Boolean(historicalDiff.previousDayEdits?.length);
  const deferredDependentsCount =
    (appliedResult as { deferredHistoricalDependentsCount?: number })
      .deferredHistoricalDependentsCount ?? 0;
  if (writesPreviousDays) {
    const run = ensureRun();
    const { fileCrossDayCorrections } = await import('../domain/previousDayCorrections');
    let lastHistoricalConflict: unknown;
    for (let attempt = 0; attempt <= MAX_FRESH_RECORD_RETRIES; attempt += 1) {
      try {
        session.check();
        const correctionResult = await fileCrossDayCorrections(
          dailyRecord,
          candidate,
          historicalDiff,
          clinicalDay ?? toIsoReportDate(candidate),
          isAdmin,
          createId,
          { actor: run.by, syncRunId: run.id },
          session
        );
        session.check();
        historicalCorrectionsPending = correctionResult.durablyQueued > 0;
        if ((!historicalCorrectionsPending || !applyPreviousDays) && finalizeHistoricalDischarges) {
          appliedResult = await finalizeHistoricalDischarges(appliedResult);
          appliedResult = await applyDeferredHistoricalDependents(
            appliedResult,
            deferredDependentsCount
          );
        }
        lastHistoricalConflict = undefined;
        break;
      } catch (error) {
        lastHistoricalConflict = error;
        if (!isVersionConflict(error)) break;
        if (attempt === MAX_FRESH_RECORD_RETRIES) break;
        onRetry?.();
      }
    }
    if (lastHistoricalConflict !== undefined) {
      throw new RayenHistoricalCorrectionAfterCommitError(
        {
          ...appliedResult,
          appliedDiff: candidateDiff,
          historicalCorrectionsPending: false,
        },
        lastHistoricalConflict
      );
    }
  }

  // Already-filed historical movements need no previous-day write or checkbox, but the
  // reviewed carried occupant still needs removal from the selected census.
  if (!writesPreviousDays && finalizeHistoricalDischarges) {
    try {
      session.check();
      appliedResult = await finalizeHistoricalDischarges(appliedResult);
      appliedResult = await applyDeferredHistoricalDependents(
        appliedResult,
        deferredDependentsCount
      );
    } catch (error) {
      throw new RayenHistoricalCorrectionAfterCommitError(
        { ...appliedResult, appliedDiff: candidateDiff, historicalCorrectionsPending: false },
        error
      );
    }
  }

  return {
    ...appliedResult,
    appliedDiff: candidateDiff,
    historicalCorrectionsPending,
  };
};
