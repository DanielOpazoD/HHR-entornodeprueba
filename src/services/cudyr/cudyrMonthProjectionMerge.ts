import type { CudyrDailyExclusion } from '@/types/domain/cudyrExclusion';
import type { CudyrHistoryObservation } from '@/types/domain/cudyrHistory';
import type { CudyrCaptureReceipt } from '@/types/domain/cudyrCapture';
import type { CudyrDischargeAudit, CudyrDischargeCorrection } from '@/types/domain/cudyrDischarge';
import type {
  CudyrArchivedDayCoverage,
  CudyrDayStatusSummary,
  CudyrReportDataset,
  CudyrReportDayCoverage,
  CudyrReportRow,
} from '@/types/domain/cudyrReport';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';

export interface CudyrMonthProjectionDayChange {
  date: string;
  revision: number;
  fingerprint: string;
  rows: CudyrReportRow[];
  coverage: CudyrReportDayCoverage;
  archive: CudyrArchivedDayCoverage;
  exclusions: CudyrDailyExclusion[];
  issues: string[];
}

export interface CudyrMonthProjectionV3Reply {
  policyVersion: 3;
  state: 'ready' | 'unchanged' | 'partial';
  month: string;
  revision: number;
  reviewRevision?: number;
  generatedAt: string;
  days: Record<string, CudyrDayStatusSummary>;
  changedDays: CudyrMonthProjectionDayChange[];
  removedDates: string[];
  monthIssues?: string[];
  official?: {
    version: string;
    savedAt: string;
    approvalRevision?: number;
    approvalId?: string;
    approvedBy?: string;
    reason?: string;
  };
  evidence?: {
    observations: CudyrHistoryObservation[];
    captures: CudyrCaptureReceipt[];
    corrections: CudyrDischargeCorrection[];
    dischargeAudit: CudyrDischargeAudit[];
  };
  readIncomplete: boolean;
}

export interface CudyrMonthProjectionV2Reply {
  policyVersion: 2;
  official: {
    state: 'missing' | 'ready' | 'unchanged';
    sourceVersion: string;
    version?: string;
    savedAt?: string;
    report?: string;
  };
}

export type CudyrMonthProjectionReply = CudyrMonthProjectionV3Reply | CudyrMonthProjectionV2Reply;

export interface CudyrIndicatorMonthEntry {
  state: 'ready' | 'missing' | 'partial';
  revision: number;
  eligible: number;
  categorized: number;
  through: string | null;
  quality: 'Oficial' | 'Provisional';
  pendingDays: number;
  reviewDays: number;
  officialVersion?: string;
}

export interface CudyrIndicatorSummaryReply {
  generatedAt: string;
  months: Record<string, CudyrIndicatorMonthEntry>;
}

export interface CudyrRecoveryPlanDayEntry {
  date: string;
  state: 'open' | 'pending' | 'conforme' | 'unmaterialized';
  reason?: CudyrDayStatusSummary['reason'];
  needsEloisa: boolean;
  dirty: boolean;
  revision: number;
}

export interface CudyrRecoveryPlanReply {
  generatedAt: string;
  monthRevisions: Record<string, number>;
  days: Record<string, CudyrRecoveryPlanDayEntry>;
}

const lastDayOfMonth = (month: string): string => {
  const [y = 2026, m = 1] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

const syncDayCoverageWithStatus = (
  cov: CudyrReportDayCoverage,
  status?: CudyrDayStatusSummary
): CudyrReportDayCoverage => {
  const { reconstructionApproval: _priorApproval, ...base } = cov;
  return {
    ...base,
    ...(status && status.state !== 'conforme' && status.recordVersion
      ? { recordVersion: status.recordVersion }
      : {}),
    ...(status?.approved ? { reconstructionApproval: status.approved } : {}),
  };
};

/** Pure date-range slicer shared across cache, loader and hooks (never mutates `report`). */
export const sliceCudyrReportDataset = (
  report: CudyrReportDataset,
  from: string,
  to: string
): CudyrReportDataset => {
  if (report.from === from && report.to === to) return report;
  const rows = report.rows.filter(row => row.date >= from && row.date <= to);
  const episodes = new Set(rows.map(row => row.clinicalEpisodeId));
  const dayStatuses = report.dayStatuses
    ? Object.fromEntries(
        Object.entries(report.dayStatuses).filter(([date]) => date >= from && date <= to)
      )
    : undefined;
  const archivedCoverage = report.archivedCoverage?.filter(
    day => day.date >= from && day.date <= to
  );
  const dayIssues = report.dayIssues
    ? Object.fromEntries(
        Object.entries(report.dayIssues).filter(([date]) => date >= from && date <= to)
      )
    : undefined;
  const issues =
    report.dayIssues !== undefined || report.monthIssues !== undefined
      ? [...new Set([...(report.monthIssues || []), ...Object.values(dayIssues || {}).flat()])]
      : report.issues;
  return {
    ...report,
    from,
    to,
    rows,
    observations: report.observations.filter(
      item => item.censusDate >= from && item.censusDate <= to
    ),
    captures: report.captures.filter(item => episodes.has(item.capture.clinicalEpisodeId)),
    corrections: report.corrections.filter(item => episodes.has(item.clinicalEpisodeId)),
    dischargeAudit: report.dischargeAudit.filter(item => episodes.has(item.clinicalEpisodeId)),
    exclusions: report.exclusions?.filter(item => item.date >= from && item.date <= to),
    coverage: report.coverage.filter(day => day.date >= from && day.date <= to),
    ...(dayStatuses ? { dayStatuses } : {}),
    ...(archivedCoverage ? { archivedCoverage } : {}),
    ...(dayIssues ? { dayIssues } : {}),
    issues,
  };
};

/**
 * Builds a complete `CudyrReportDataset` from a Policy v3 month projection reply.
 * When `reply.state === 'unchanged'`, reuses `previous` cleanly with updated freshness metadata.
 */
export const mergeCudyrMonthProjection = (
  reply: CudyrMonthProjectionV3Reply,
  previous?: CudyrReportDataset
): CudyrReportDataset => {
  const from = `${reply.month}-01`;
  const to = lastDayOfMonth(reply.month);

  if (reply.state === 'unchanged' && previous) {
    const covered = new Set(previous.coverage.map(day => day.date));
    const missingAnyDay = Object.keys(reply.days || {}).some(date => !covered.has(date));
    const readIncomplete = Boolean(reply.readIncomplete || missingAnyDay);
    return {
      ...previous,
      policyVersion: 3,
      monthRevision: reply.revision,
      reviewRevision: reply.reviewRevision ?? previous.reviewRevision,
      generatedAt: reply.generatedAt,
      loadedAt: new Date().toISOString(),
      officialSnapshot:
        !readIncomplete && reply.official
          ? { version: reply.official.version, savedAt: reply.official.savedAt }
          : undefined,
      readIncomplete,
      ...(missingAnyDay
        ? {
            issues: [
              ...new Set([
                ...previous.issues,
                'Lectura incompleta de días proyectados; vuelva a consultar.',
              ]),
            ],
          }
        : {}),
    };
  }

  const rowsByDate = new Map<string, CudyrReportRow[]>();
  const coverageByDate = new Map<string, CudyrReportDayCoverage>();
  const archiveByDate = new Map<string, CudyrArchivedDayCoverage>();
  const exclusionsByDate = new Map<string, CudyrDailyExclusion[]>();
  const issuesByDate = new Map<string, string[]>();

  if (previous) {
    for (const row of previous.rows) {
      const list = rowsByDate.get(row.date) || [];
      list.push(row);
      rowsByDate.set(row.date, list);
    }
    for (const cov of previous.coverage) coverageByDate.set(cov.date, cov);
    for (const arc of previous.archivedCoverage || []) archiveByDate.set(arc.date, arc);
    for (const excl of previous.exclusions || []) {
      const list = exclusionsByDate.get(excl.date) || [];
      list.push(excl);
      exclusionsByDate.set(excl.date, list);
    }
    for (const [date, list] of Object.entries(previous.dayIssues || {})) {
      if (list.length) issuesByDate.set(date, list);
    }
  }

  for (const removed of reply.removedDates || []) {
    rowsByDate.delete(removed);
    coverageByDate.delete(removed);
    archiveByDate.delete(removed);
    exclusionsByDate.delete(removed);
    issuesByDate.delete(removed);
  }

  for (const change of reply.changedDays || []) {
    rowsByDate.set(change.date, change.rows);
    coverageByDate.set(change.date, change.coverage);
    archiveByDate.set(change.date, change.archive);
    exclusionsByDate.set(change.date, change.exclusions || []);
    if (change.issues?.length) issuesByDate.set(change.date, change.issues);
    else issuesByDate.delete(change.date);
  }

  const activeDates = new Set(Object.keys(reply.days || {}));
  for (const date of [...coverageByDate.keys()]) {
    if (!activeDates.has(date)) {
      rowsByDate.delete(date);
      coverageByDate.delete(date);
      archiveByDate.delete(date);
      exclusionsByDate.delete(date);
      issuesByDate.delete(date);
    }
  }

  const rows = [...rowsByDate.values()]
    .flat()
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) || a.bedId.localeCompare(b.bedId) || a.key.localeCompare(b.key)
    );
  const coverage = [...coverageByDate.values()]
    .map(cov => syncDayCoverageWithStatus(cov, reply.days?.[cov.date]))
    .sort((a, b) => a.date.localeCompare(b.date));
  const archivedCoverage = [...archiveByDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  const exclusions = [...exclusionsByDate.values()].flat();
  const monthIssues = [...new Set(reply.monthIssues || [])];
  const dayIssues = Object.fromEntries(
    [...issuesByDate.entries()].filter(([, list]) => list.length > 0)
  );
  const issues = [...new Set([...monthIssues, ...Object.values(dayIssues).flat()])];
  const missingAnyDay = [...activeDates].some(date => !coverageByDate.has(date));
  const readIncomplete = Boolean(reply.readIncomplete || missingAnyDay);

  return {
    schemaVersion: 1,
    policyVersion: 3,
    monthRevision: reply.revision,
    reviewRevision: reply.reviewRevision ?? 0,
    officialSnapshot:
      !readIncomplete && reply.official
        ? { version: reply.official.version, savedAt: reply.official.savedAt }
        : undefined,
    dayStatuses: reply.days,
    archivedCoverage,
    from,
    to,
    generatedAt: reply.generatedAt,
    loadedAt: new Date().toISOString(),
    rows,
    observations: reply.evidence?.observations ?? [],
    captures: reply.evidence?.captures ?? [],
    corrections: reply.evidence?.corrections ?? [],
    dischargeAudit: reply.evidence?.dischargeAudit ?? [],
    exclusions,
    coverage,
    monthIssues,
    dayIssues,
    issues: missingAnyDay
      ? [...new Set([...issues, 'Lectura incompleta de días proyectados; vuelva a consultar.'])]
      : issues,
    readIncomplete,
  };
};

/** Blocks approval and export, but says nothing about how complete the Firebase read was. */
export const LOCAL_PENDING_SAVE_ISSUE =
  'Guardado pendiente en este dispositivo; sincronice antes de aprobar o exportar.';

/**
 * Ephemeral author-local overlay: marks rows as `guardado_pendiente` when the current browser
 * still has unsynced offline CUDYR writes, without mutating the shared clean cache.
 */
export const applyLocalPendingCudyrOverlay = (
  dataset: CudyrReportDataset,
  pending: Array<{ clinicalEpisodeId: string; dates: string[]; contextUnknownBefore?: string }>
): CudyrReportDataset => {
  if (!pending.length || dataset.officialSnapshot) return dataset;
  const unknownToday = getClinicalCalendarDateISO(
    dataset.generatedAt ? new Date(dataset.generatedAt) : new Date()
  );
  let matchedAny = false;
  let unmatchedInRange = false;
  const unmatchedDates = new Set<string>();
  let unmatchedMonthWide = false;

  for (const item of pending) {
    const relevantDates = item.dates.filter(d => d >= dataset.from && d <= dataset.to);
    const hasUnknownInRange =
      Boolean(item.contextUnknownBefore) &&
      item.contextUnknownBefore! >= dataset.from &&
      unknownToday >= dataset.from;
    if (!relevantDates.length && !hasUnknownInRange) continue;
    if (!item.clinicalEpisodeId) {
      unmatchedInRange = true;
      if (relevantDates.length) relevantDates.forEach(d => unmatchedDates.add(d));
      else unmatchedMonthWide = true;
      continue;
    }
    // Check each explicitly queued date individually so a match on day D never hides missing day D+1.
    for (const date of relevantDates) {
      const foundOnDate = dataset.rows.some(
        row => row.clinicalEpisodeId === item.clinicalEpisodeId && row.date === date
      );
      if (!foundOnDate) {
        unmatchedInRange = true;
        unmatchedDates.add(date);
      }
    }
  }

  const matchedDates = new Set<string>();
  const rows = dataset.rows.map(row => {
    if (!row.clinicalEpisodeId || row.cudyrStatus === 'por_revisar') return row;
    const isPending = pending.some(
      item =>
        item.clinicalEpisodeId === row.clinicalEpisodeId &&
        (item.dates.includes(row.date) ||
          (Boolean(item.contextUnknownBefore) && row.date <= item.contextUnknownBefore!))
    );
    if (!isPending) return row;
    matchedAny = true;
    matchedDates.add(row.date);
    return { ...row, cudyrStatus: 'guardado_pendiente' as const };
  });

  if (!matchedAny && !unmatchedInRange) return dataset;
  const affectedDates = new Set([...matchedDates, ...unmatchedDates]);
  const nextDayStatuses = dataset.dayStatuses
    ? Object.fromEntries(
        Object.entries(dataset.dayStatuses).map(([date, status]) => [
          date,
          unmatchedMonthWide || affectedDates.has(date)
            ? {
                ...status,
                // A day still within its application window stays open: nothing is overdue yet.
                state: status.state === 'open' ? ('open' as const) : ('pending' as const),
                reason: 'local_unsaved' as const,
                archiveState: status.state === 'open' ? ('open' as const) : ('pending' as const),
                approvable: false,
              }
            : status,
        ])
      )
    : undefined;
  const nextArchivedCoverage = dataset.archivedCoverage?.map(day =>
    (unmatchedMonthWide || affectedDates.has(day.date)) && day.state !== 'open'
      ? {
          ...day,
          state: 'pending' as const,
          reason: 'Guardado local pendiente de sincronización.',
        }
      : day
  );
  const nextDayIssues =
    unmatchedInRange && !unmatchedMonthWide && unmatchedDates.size > 0
      ? {
          ...(dataset.dayIssues || {}),
          ...Object.fromEntries(
            [...unmatchedDates].map(date => [
              date,
              [...new Set([...(dataset.dayIssues?.[date] || []), LOCAL_PENDING_SAVE_ISSUE])],
            ])
          ),
        }
      : dataset.dayIssues;
  const nextMonthIssues =
    unmatchedInRange && unmatchedMonthWide
      ? [...new Set([...(dataset.monthIssues || []), LOCAL_PENDING_SAVE_ISSUE])]
      : dataset.monthIssues;
  const nextIssues = unmatchedInRange
    ? [...new Set([...dataset.issues, LOCAL_PENDING_SAVE_ISSUE])]
    : dataset.issues;
  return {
    ...dataset,
    rows,
    localPendingApplied: true,
    ...(nextDayStatuses ? { dayStatuses: nextDayStatuses } : {}),
    ...(nextArchivedCoverage ? { archivedCoverage: nextArchivedCoverage } : {}),
    ...(nextDayIssues ? { dayIssues: nextDayIssues } : {}),
    ...(nextMonthIssues ? { monthIssues: nextMonthIssues } : {}),
    // The issue alone blocks export and approval. Firebase was read in full, so this must not be
    // reported as an incomplete read: that would discard the month just received.
    ...(unmatchedInRange
      ? {
          readIncomplete: dataset.readIncomplete ?? Boolean(dataset.issues.length),
          issues: nextIssues,
        }
      : {}),
  };
};

export const markLocalPendingReadIncomplete = (
  dataset: CudyrReportDataset
): CudyrReportDataset => ({
  ...dataset,
  readIncomplete: true,
  issues: [
    ...new Set([
      ...dataset.issues,
      'No se pudo verificar la cola local de CUDYR pendientes en este dispositivo.',
    ]),
  ],
});

/** Combines multiple single-month datasets when a query spans adjacent months. */
export const combineCudyrMonthParts = (
  parts: CudyrReportDataset[],
  from: string,
  to: string
): CudyrReportDataset => {
  const first = parts[0]!;
  const last = parts[parts.length - 1]!;
  if (parts.length === 1) return sliceCudyrReportDataset(first, from, to);
  const rows = parts
    .flatMap(p => p.rows)
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) || a.bedId.localeCompare(b.bedId) || a.key.localeCompare(b.key)
    );
  const coverage = parts.flatMap(p => p.coverage).sort((a, b) => a.date.localeCompare(b.date));
  const archivedCoverage = parts
    .flatMap(p => p.archivedCoverage || [])
    .sort((a, b) => a.date.localeCompare(b.date));
  const dayStatuses = Object.assign({}, ...parts.map(p => p.dayStatuses || {}));
  const readIncomplete = parts.some(p => Boolean(p.readIncomplete));
  return sliceCudyrReportDataset(
    {
      schemaVersion: 1,
      policyVersion: 3,
      from: first.from,
      to: last.to,
      generatedAt: last.generatedAt,
      loadedAt: new Date().toISOString(),
      rows,
      observations: parts.flatMap(p => p.observations),
      captures: parts.flatMap(p => p.captures),
      corrections: parts.flatMap(p => p.corrections),
      dischargeAudit: parts.flatMap(p => p.dischargeAudit),
      exclusions: parts.flatMap(p => p.exclusions || []),
      coverage,
      archivedCoverage,
      dayStatuses,
      issues: [...new Set(parts.flatMap(p => p.issues))],
      readIncomplete,
    },
    from,
    to
  );
};
