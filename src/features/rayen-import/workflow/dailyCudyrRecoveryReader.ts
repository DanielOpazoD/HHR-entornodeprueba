import type { DailyRecord } from '@/types/domain/dailyRecord';
import type {
  ClinicalFillDeps,
  DailyCudyrRecoveryResult,
} from '../contracts/clinicalFillContracts';
import { getNextDay } from '@/utils/clinicalDayUtils';
import { previousCensusIsoDay } from '@/domain/evaluationScales/importedCudyr';
import { resolveCudyrPendingStatus } from '@/domain/cudyr/cudyrPending';
import {
  captureCudyrMonthlyReport,
  CudyrMonthlyReportArchiveError,
} from '@/services/cudyr/cudyrMonthlyReportCapture';
import { CudyrReportUnreadableError } from '@/services/cudyr/cudyrSupplementFile';
import type {
  ClinicalReadErrorCode,
  CudyrRecoveryDetail,
  RayenSyncIssueReason,
} from '@/types/domain/rayenSync';
import {
  planDailyCudyrGaps,
  recoverDailyCudyrGap,
} from '@/features/rayen-import/services/dailyCudyrRecoveryPlan';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { readClinicalFillDerivedView } from './clinicalFillDerivedView';
import { buildClinicalFillError } from '../observability/rayenSyncDiagnostics';

import { collectCudyrCaptureEpisodes } from '../domain/cudyrCapturePlan';
import {
  collectSafeClinicalEpisodeIds,
  type StructuralConflict,
} from '../domain/rayenCensusPersistenceGuard';

/** Discharges remain identified by episode even when another patient occupies their former bed. */
export const collectDailyCudyrRecoveryEpisodes = ({
  acceptedRecord,
  currentRecord,
  conflicts,
  pendingEpisodeIds,
}: {
  acceptedRecord: DailyRecord;
  currentRecord: DailyRecord;
  conflicts: readonly StructuralConflict[];
  pendingEpisodeIds?: readonly string[];
}): string[] =>
  collectSafeClinicalEpisodeIds(
    currentRecord,
    conflicts,
    collectCudyrCaptureEpisodes(acceptedRecord)
  ).filter(id => !pendingEpisodeIds || pendingEpisodeIds.includes(id));

/** This reader is installed only for a user-initiated daily synchronization (or its retry). */
export const createDailyCudyrRecoveryReader = ({
  signal,
  loadDay,
  now = () => new Date(),
  capture = captureCudyrMonthlyReport,
  conformeDates,
}: {
  signal: AbortSignal;
  loadDay: (date: string) => Promise<DailyRecord | null>;
  now?: () => Date;
  capture?: typeof captureCudyrMonthlyReport;
  conformeDates?: ReadonlySet<string>;
}): NonNullable<ClinicalFillDeps['recoverMissingCudyr']> => {
  const guard = guardAuthoringSession({ signal });
  const { check } = guard;
  return async (record, episodes, source) => {
    const result: DailyCudyrRecoveryResult = { current: new Map(), previous: [], errors: [] };
    if (!episodes.length) return result;
    check();
    const records = [record];
    const previousDate = previousCensusIsoDay(record.date);
    const currentConforme = Boolean(conformeDates?.has(record.date));
    const previousConforme = Boolean(conformeDates?.has(previousDate));
    if (currentConforme && previousConforme) return result;
    const warn = (
      episode: string | undefined,
      cudyrRecovery: CudyrRecoveryDetail,
      reason: RayenSyncIssueReason = 'source_unavailable',
      error: unknown = cudyrRecovery.kind,
      cause?: ClinicalReadErrorCode
    ) =>
      result.errors.push(
        buildClinicalFillError({
          bedId: '*',
          ...(episode ? { clinicalEpisodeId: episode } : {}),
          source: 'cudyr',
          reason,
          cudyrRecovery,
          error,
          ...(cause ? { cause } : {}),
        })
      );
    const at = now();
    const gaps = currentConforme ? [] : planDailyCudyrGaps([record], episodes, source, at);
    const readDay = async (date: string) => {
      check();
      const day = await loadDay(date);
      check();
      if (day && day.date !== date) throw new Error('El censo corresponde a otra fecha.');
      return day;
    };
    const priorDue =
      !previousConforme && resolveCudyrPendingStatus(previousDate, at).phase === 'overdue';
    const nextDate = getNextDay(record.date);
    const hasSelectedGaps = gaps.length > 0;
    try {
      // A gap on the selected night already requires both identity checks.
      const [prior, next] = await Promise.all([
        priorDue ? readDay(previousDate) : null,
        hasSelectedGaps ? readDay(nextDate) : null,
      ]);
      check();
      if (prior) {
        const view = await readClinicalFillDerivedView(prior, () => readDay(previousDate));
        check();
        records.push(view.record);
        gaps.push(...planDailyCudyrGaps([view.record], episodes, source, at, record.date));
      } else if (
        priorDue &&
        episodes.some(
          id =>
            !Object.values(record.beds).some(
              p => p.clinicalEpisodeId === id || p.clinicalCrib?.clinicalEpisodeId === id
            )
        )
      )
        warn(undefined, { kind: 'read_failed', targetDate: null });

      if (!gaps.length) return result;
      // Even a prior-only gap can depend on a later readmission. Never write to the following day.
      const applicationDay =
        !hasSelectedGaps && resolveCudyrPendingStatus(record.date, at).phase === 'overdue'
          ? await readDay(nextDate)
          : next;
      if (applicationDay) records.push(applicationDay);
    } catch {
      check();
      warn(undefined, { kind: 'read_failed', targetDate: null }, 'record_load_failed');
      return result;
    }
    for (const month of new Set(gaps.map(gap => gap.sourceDate.slice(0, 7)))) {
      check();
      const monthGaps = gaps.filter(gap => gap.sourceDate.startsWith(month));
      try {
        const report = await capture(month, signal, guard);
        check();
        if (
          Date.parse(report.capturedAt) > now().getTime() + 10000 ||
          monthGaps.some(
            gap =>
              resolveCudyrPendingStatus(gap.date, new Date(report.capturedAt)).phase !== 'overdue'
          )
        ) {
          for (const gap of monthGaps)
            warn(gap.clinicalEpisodeId, { kind: 'documentary_inconclusive', targetDate: gap.date });
          continue;
        }
        for (const gap of monthGaps) {
          const resolution = recoverDailyCudyrGap(gap, records, report);
          if (resolution.kind === 'not_applicable' || resolution.kind === 'not_recorded') continue;
          if (resolution.kind !== 'recovered') {
            warn(gap.clinicalEpisodeId, { kind: resolution.kind, targetDate: gap.date });
          } else if (gap.date === record.date)
            result.current.set(gap.clinicalEpisodeId, resolution.cudyr);
          else
            result.previous.push({
              clinicalEpisodeId: gap.clinicalEpisodeId,
              cudyr: resolution.cudyr,
            });
        }
      } catch (error) {
        check();
        const archiveFailed = error instanceof CudyrMonthlyReportArchiveError;
        // Eloísa delivered the report but HHR cannot read it: a retry reads the same file.
        const unreadable = error instanceof CudyrReportUnreadableError;
        for (const gap of monthGaps)
          warn(
            gap.clinicalEpisodeId,
            {
              kind: archiveFailed ? 'archive_unconfirmed' : 'read_failed',
              targetDate: gap.date,
            },
            archiveFailed ? 'historical_archive_failed' : 'source_unavailable',
            error,
            unreadable ? 'invalid_response' : undefined
          );
      }
    }
    check();
    return result;
  };
};
