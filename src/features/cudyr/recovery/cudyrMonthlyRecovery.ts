import {
  captureCudyrMonthlyReport,
  CudyrExtensionTimeout,
  cudyrMonthlyReportPorts,
} from '@/services/cudyr/cudyrMonthlyReportCapture';
import { cudyrReportCache } from '@/services/cudyr/cudyrReportCache';
import type { CudyrReportDataset } from '@/types/domain/cudyrReport';
import { loadCudyrReport, type CudyrReportSources } from '@/services/cudyr/cudyrReportLoader';
import { monthlySourceIsFinal } from '@/services/cudyr/cudyrMonthlyProjection';
import { verifyCudyrMonthlySources } from './cudyrMonthlyVerification';
import type {
  loadCudyrCensusSources,
  saveCudyrCensusSource,
  readCudyrCensusFile,
} from '@/services/cudyr/cudyrCensusSourceService';
import { resolveCudyrPendingStatus } from '@/domain/cudyr/cudyrPending';
import { authoringSessionScope, guardAuthoringSession } from '@/services/session/authoringSession';
import {
  loadCudyrSupplements,
  type ArchivedCudyrSupplement,
} from '@/services/cudyr/cudyrSupplementService';

import { monthlyRecoveryWindow, pendingCudyrRecoveryPlan } from './cudyrMonthlyRecoveryPlan';
import { cudyrArchiveCoverage } from '@/services/cudyr/cudyrArchiveCoverage';
export { monthlyRecoveryWindow } from './cudyrMonthlyRecoveryPlan';

export interface MonthlyRecoveryProgress {
  reportMonth: string;
  status: 'reading' | 'reused' | 'saved' | 'failed';
  detail?: string;
}
export interface MonthlyRecoveryResult {
  through?: string;
  pendingDays?: number;
  expectedReports?: number;
  verificationResult?: ReturnType<typeof verifyCudyrMonthlySources>;
  verificationError?: string;
  /** Closed days still unverified after this run; only set when the final HHR read is complete. */
  remainingDays?: string[];
  reports: ArchivedCudyrSupplement[];
  recovered: number;
  reused: number;
  failures: string[];
  extensionTimeout?: boolean;
  /** Documentary reports alone never establish a complete episode query or absence. */
  verification: 'documentary';
}
const FINAL_READ_INCOMPLETE =
  'La lectura final de HHR quedó incompleta; falta completar la conciliación. Puede reintentar.';

/** P2-C: Single source of truth for closed days still unresolved after or without Eloísa queries. */
const unresolvedClosedDays = (
  data: CudyrReportDataset,
  period: { from: string; last: string },
  at: Date
): string[] => {
  if (data.officialSnapshot) return [];
  if (data.policyVersion === 3 && data.dayStatuses) {
    return Object.values(data.dayStatuses)
      .filter(
        status =>
          status.date >= period.from &&
          status.date <= period.last &&
          (status.state !== 'conforme' || status.dirty)
      )
      .map(status => status.date)
      .sort();
  }
  return cudyrArchiveCoverage(data, at)
    .filter(day => day.state === 'pending')
    .map(day => day.date);
};
const dependencies = {
  ...cudyrMonthlyReportPorts,
  load: loadCudyrSupplements,
  readCensus: loadCudyrReport,
};

/** Explicit action only. Each server-acknowledged source report is the resumable checkpoint. */
export const recoverCudyrMonthlyReports = async (
  month: string,
  signal: AbortSignal,
  onProgress: (progress: MonthlyRecoveryProgress) => void,
  ports: typeof dependencies & {
    /** Optional legacy daily census XLS hook; omitted by default (HHR census is authoritative). */
    census?: {
      load: typeof loadCudyrCensusSources;
      save: typeof saveCudyrCensusSource;
      readFile: typeof readCudyrCensusFile;
    };
  } = dependencies,
  now = new Date()
): Promise<MonthlyRecoveryResult> => {
  const startedAt = Date.now();
  const period = monthlyRecoveryWindow(month, now);
  if (!period) throw new Error('Aún no hay turnos cerrados para verificar en este mes.');
  const guard = guardAuthoringSession({ signal });
  const { check } = guard;
  const scope = authoringSessionScope(guard.session);
  check();
  const remember = (data: CudyrReportDataset, readStartedAtSeq?: number) => {
    check();
    if (ports.readCensus === loadCudyrReport && scope) {
      return cudyrReportCache(loadCudyrReport, scope, true).put(
        {
          ...data,
          loadedAt: new Date().toISOString(),
          readStartedAt: new Date(startedAt).toISOString(),
        },
        readStartedAtSeq !== undefined ? { startedAtSeq: readStartedAtSeq } : undefined
      );
    }
    return { accepted: true };
  };
  // Re-read authoritative HHR state before deciding what is still missing.
  // Omit `onSources` on routine Policy v3 reads so the 1-call server projection path is used
  // and completely conforme months finish in 1 index check with 0 supplement/Eloísa calls.
  const passOnSources = Boolean(ports.census) || ports.readCensus !== loadCudyrReport;
  const readPeriod = async () => {
    const readStartedAtSeq =
      ports.readCensus === loadCudyrReport && scope
        ? cudyrReportCache(loadCudyrReport, scope, true).currentSeq()
        : undefined;
    let sources: CudyrReportSources | undefined;
    const data = passOnSources
      ? await ports.readCensus(period.from, period.last, signal, undefined, value => {
          sources = value;
        })
      : await ports.readCensus(period.from, period.last, signal);
    check();
    return { data, sources, startedAtSeq: readStartedAtSeq };
  };
  const initial = await readPeriod();
  const baseline = initial.data;
  const plan = pendingCudyrRecoveryPlan(baseline, now);
  const result: MonthlyRecoveryResult = {
    reports: [],
    recovered: 0,
    reused: 0,
    failures: [],
    verification: 'documentary',
    through: period.last,
    pendingDays: plan.dates.length,
    expectedReports: plan.reportMonths.length,
  };
  if (!plan.dates.length) {
    const putOutcome = remember(baseline, initial.startedAtSeq);
    if (
      putOutcome.invalidatedIncomplete ||
      putOutcome.needsFullRevalidation ||
      putOutcome.supersededByWatermark ||
      putOutcome.evictedV2
    ) {
      result.verificationError = FINAL_READ_INCOMPLETE;
    } else if (!putOutcome.accepted && 'newerCached' in putOutcome && putOutcome.newerCached) {
      if (putOutcome.newerCached.officialSnapshot) {
        result.remainingDays = [];
      } else {
        result.verificationError = FINAL_READ_INCOMPLETE;
      }
    } else {
      result.remainingDays = unresolvedClosedDays(baseline, period, now);
    }
    return result;
  }
  // Only probe a neighboring daily census when legacy daily census XLS capture is explicitly enabled.
  if (
    ports.census &&
    plan.censusDates.includes(period.next) &&
    resolveCudyrPendingStatus(period.next, now).phase === 'overdue'
  ) {
    const neighbor = await ports.readCensus(period.next, period.next, signal);
    check();
    const neighborPlan = pendingCudyrRecoveryPlan(neighbor, now);
    if (!neighborPlan.dates.includes(period.next))
      plan.censusDates = plan.censusDates.filter(date => date !== period.next);
  }

  // Failed archive reads abort: never replace an unknown archive with an assumed empty one.
  const archived =
    initial.sources?.supplements ?? (await ports.load(period.from, period.next, signal));
  check();
  const lastPending = plan.dates.at(-1)!;
  const usableReport = (report: ArchivedCudyrSupplement, month: string, through: Date) =>
    report.month === month && monthlySourceIsFinal(report, lastPending, through);
  const failed = (reportMonth: string, error: unknown) => {
    check();
    if (!(error instanceof Error)) throw error;
    result.failures.push(reportMonth);
    onProgress({ reportMonth, status: 'failed', detail: error.message });
    // One silent bridge would otherwise cost 40 seconds for every remaining source.
    if (error instanceof CudyrExtensionTimeout) result.extensionTimeout = true;
  };
  let sourcesMayHaveChanged = false;
  if (ports.census) {
    const existing =
      initial.sources?.censusSources ?? (await ports.census.load(period.from, period.next, signal));
    check();
    for (const date of plan.censusDates) {
      check();
      const reusable = existing.some(
        a =>
          a.date === date &&
          [a.observedAt, a.importedAt].every(
            t =>
              Number.isFinite(Date.parse(t)) &&
              Date.parse(t) <= now.getTime() &&
              resolveCudyrPendingStatus(date > period.last ? period.last : date, new Date(t))
                .phase === 'overdue'
          )
      );
      if (reusable) {
        onProgress({ reportMonth: date, status: 'reused' });
        continue;
      }
      onProgress({ reportMonth: date, status: 'reading' });
      try {
        const source = await ports.fetchReport(date.slice(0, 7), signal, date);
        check();
        const parsed = await ports.census.readFile(source.base64, signal);
        check();
        if (parsed.date !== date) throw new Error('Censo de otra fecha.');
        sourcesMayHaveChanged = true;
        const saved = await ports.census.save(parsed, source.base64, source.capturedAt, guard);
        check();
        if (!saved.persisted) throw new Error('Guardado censal no confirmado.');
        onProgress({ reportMonth: date, status: 'saved' });
      } catch (error) {
        failed(date, error);
        if (result.extensionTimeout) break;
      }
    }
  }
  for (const reportMonth of plan.reportMonths) {
    if (result.extensionTimeout) break;
    check();
    const existing = archived.some(r => usableReport(r, reportMonth, now));
    if (existing) {
      result.reused++;
      onProgress({ reportMonth, status: 'reused' });
      continue;
    }
    onProgress({ reportMonth, status: 'reading' });
    try {
      await captureCudyrMonthlyReport(reportMonth, signal, guard, ports);
      result.recovered++;
      onProgress({ reportMonth, status: 'saved' });
    } catch (error) {
      failed(reportMonth, error);
      if (result.extensionTimeout) break;
    }
    sourcesMayHaveChanged = true;
  }
  check();
  if (result.extensionTimeout && !sourcesMayHaveChanged) {
    remember(baseline, initial.startedAtSeq);
    return result;
  }
  try {
    // A save can succeed even if its reply is lost. Use a new server read after any attempt.
    const final = sourcesMayHaveChanged || baseline.issues.length ? await readPeriod() : initial;
    const census = final.data;
    const reports =
      final.sources?.supplements ??
      (sourcesMayHaveChanged ? await ports.load(period.from, period.next, signal) : archived);
    check();
    const completedAt = new Date(now.getTime() + Math.max(0, Date.now() - startedAt));
    result.reports = plan.reportMonths.flatMap(reportMonth =>
      reports
        .filter(r => usableReport(r, reportMonth, completedAt))
        .sort(
          (a, b) =>
            Date.parse(b.capture!.observedAt) - Date.parse(a.capture!.observedAt) ||
            b.importedAt.localeCompare(a.importedAt)
        )
        .slice(0, 1)
    );
    // Skip redundant verification of already-conforme days; only verify mutable/pending days.
    const daysToVerify =
      census.policyVersion === 3 && census.dayStatuses
        ? new Set(
            Object.values(census.dayStatuses)
              .filter(day => day.state !== 'conforme' || day.dirty)
              .map(day => day.date)
          )
        : null;
    const datasetForVerification =
      daysToVerify && daysToVerify.size < census.coverage.length
        ? {
            ...census,
            rows: census.rows.filter(row => daysToVerify.has(row.date)),
            coverage: census.coverage.filter(day => daysToVerify.has(day.date)),
          }
        : census;
    const fullDaysAvailable = census.coverage.filter(d => d.state === 'disponible').length;
    const fullExpectedDays = Number(census.to.slice(8));
    const fullCensusVerified = census.coverage.filter(
      d => d.censusVerification?.state === 'verified'
    ).length;
    const rawVerification =
      daysToVerify && daysToVerify.size === 0
        ? {
            checks: [],
            censusVerified: fullCensusVerified,
            daysAvailable: fullDaysAvailable,
            expectedDays: fullExpectedDays,
            censusIncomplete: fullDaysAvailable < fullExpectedDays,
            unresolved: 0,
          }
        : verifyCudyrMonthlySources(datasetForVerification, result.reports);
    result.verificationResult = {
      ...rawVerification,
      daysAvailable: fullDaysAvailable,
      expectedDays: fullExpectedDays,
      censusVerified: fullCensusVerified,
      censusIncomplete: fullDaysAvailable < fullExpectedDays,
    };
    // A partial read can complete on retry; only a complete one shows what is truly left.
    const putOutcome = remember(census, final.startedAtSeq);
    if (
      census.readIncomplete === true ||
      census.issues.length > 0 ||
      census.coverage.some(day => day.state === 'error') ||
      putOutcome.invalidatedIncomplete ||
      putOutcome.needsFullRevalidation ||
      putOutcome.supersededByWatermark ||
      putOutcome.evictedV2
    ) {
      result.verificationError = FINAL_READ_INCOMPLETE;
      delete result.remainingDays;
    } else if (!putOutcome.accepted && 'newerCached' in putOutcome && putOutcome.newerCached) {
      // R19-04: Never report stale pending days from an obsolete revision when a concurrent
      // higher revision already superseded it (or made the month official)!
      if (putOutcome.newerCached.officialSnapshot) {
        result.remainingDays = [];
      } else {
        result.verificationError = FINAL_READ_INCOMPLETE;
        delete result.remainingDays;
      }
    } else {
      result.remainingDays = unresolvedClosedDays(census, period, completedAt);
    }
  } catch {
    check(); // Cancellation/session changes still invalidate this caller.
    result.verificationError = FINAL_READ_INCOMPLETE;
  }
  return result;
};
