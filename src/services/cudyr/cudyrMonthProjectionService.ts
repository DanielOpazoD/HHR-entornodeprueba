import type { CudyrDailyExclusion } from '@/types/domain/cudyrExclusion';
import type { CudyrHistoryObservation } from '@/types/domain/cudyrHistory';
import type { CudyrCaptureReceipt } from '@/types/domain/cudyrCapture';
import type { CudyrDischargeAudit, CudyrDischargeCorrection } from '@/types/domain/cudyrDischarge';
import { cudyrDayMatchesClientContentDigest } from './cudyrDayFingerprint';
import {
  isValidOfficialVersionString,
  isValidStrictIsoTimestamp,
} from '@/services/cudyr/cudyrReportCacheWatermarks';
import type {
  CudyrArchivedDayCoverage,
  CudyrDayStatusSummary,
  CudyrReportDataset,
  CudyrReportDayCoverage,
  CudyrReportRow,
} from '@/types/domain/cudyrReport';
import type { AuthoringSessionGuard } from '@/services/session/authoringSession';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';
import { callCudyrFunction } from './cudyrFunctionsCall';
import { cudyrReportTotals } from './cudyrReportModel';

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

export const readCudyrMonthProjection = (
  params: {
    month: string;
    detail?: 'control' | 'full';
    knownDays?: Record<string, number>;
    knownRevision?: number;
    knownOfficialVersion?: string;
  },
  guard: AuthoringSessionGuard,
  options?: { onResponse?: (data: CudyrMonthProjectionReply) => void }
) =>
  callCudyrFunction<CudyrMonthProjectionReply>(
    'readCudyrHistory',
    {
      kind: 'month-projection',
      month: params.month,
      detail: params.detail ?? 'control',
      ...(params.knownDays && Object.keys(params.knownDays).length
        ? { knownDays: params.knownDays }
        : {}),
      ...(params.knownRevision !== undefined ? { knownRevision: params.knownRevision } : {}),
      ...(params.knownOfficialVersion ? { knownOfficialVersion: params.knownOfficialVersion } : {}),
    },
    guard,
    options
  );

export const readCudyrIndicatorSummary = (
  throughMonth: string,
  guard: AuthoringSessionGuard,
  options?: { onResponse?: (data: CudyrIndicatorSummaryReply) => void }
) =>
  callCudyrFunction<CudyrIndicatorSummaryReply>(
    'readCudyrHistory',
    { kind: 'indicator-summary', throughMonth },
    guard,
    options
  );

export const readCudyrRecoveryPlan = (
  params: { month?: string; dates?: string[] },
  guard: AuthoringSessionGuard
) =>
  callCudyrFunction<CudyrRecoveryPlanReply>(
    'readCudyrHistory',
    {
      kind: 'recovery-plan',
      ...(params.month ? { month: params.month } : {}),
      ...(params.dates?.length ? { dates: params.dates } : {}),
    },
    guard
  );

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

const hasAllCoverageDates = (dates: readonly string[], dataset?: CudyrReportDataset): boolean => {
  if (!dataset) return false;
  const present = new Set(dataset.coverage.map(day => day.date));
  return dates.every(date => present.has(date));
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
  const officialMonths = report.officialMonths?.filter(
    m => m >= from.slice(0, 7) && m <= to.slice(0, 7)
  );
  const officialMonthVersions = report.officialMonthVersions
    ? Object.fromEntries(
        Object.entries(report.officialMonthVersions).filter(
          ([m]) => m >= from.slice(0, 7) && m <= to.slice(0, 7)
        )
      )
    : undefined;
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
    ...(officialMonths?.length ? { officialMonths } : {}),
    ...(officialMonthVersions && Object.keys(officialMonthVersions).length
      ? { officialMonthVersions }
      : {}),
    issues,
  };
};

/**
 * R11-11 & R12-10: Returns missing/inconsistent dates in `reply` / `merged`:
 * - Enforces every day of an official month (`01..lastDay`) is present in `reply.days`.
 * - Enforces every day in `reply.days` belongs to `reply.month`, exists in `merged.coverage`,
 *   and agrees with canonical `cudyrReportTotals(rows)`.
 * - Rejects out-of-range rows, out-of-range coverage dates, or mismatched `changedDays` rows.
 */
export const missingDatesInProjection = (
  reply: CudyrMonthProjectionV3Reply,
  merged: CudyrReportDataset
): string[] => {
  const monthPrefix = `${reply.month}-`;
  const present = new Set(merged.coverage.map(day => day.date));
  const missing = new Set<string>();
  const rowsByDate = new Map<string, CudyrReportRow[]>();
  for (const row of merged.rows || []) {
    if (
      !row?.date ||
      !(row.date in reply.days) ||
      !row.date.startsWith(monthPrefix) ||
      row.date < merged.from ||
      row.date > merged.to
    ) {
      missing.add(row?.date || '__out_of_range__');
      continue;
    }
    const list = rowsByDate.get(row.date);
    if (list) list.push(row);
    else rowsByDate.set(row.date, [row]);
  }
  for (const cov of merged.coverage || []) {
    if (!cov?.date || !(cov.date in reply.days) || !cov.date.startsWith(monthPrefix)) {
      missing.add(cov?.date || '__out_of_range__');
    }
  }
  for (const changed of reply.changedDays || []) {
    if (
      !changed?.date ||
      !(changed.date in reply.days) ||
      !(changed.rows || []).every(r => r?.date === changed.date)
    ) {
      missing.add(changed?.date || '__out_of_range__');
    }
  }
  // R12-10 & R13-07: Validate expected calendar coverage for BOTH official AND provisional months!
  const [y = 2026, m = 1] = reply.month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const firstIso = `${reply.month}-01`;
  const lastIso = `${reply.month}-${String(lastDay).padStart(2, '0')}`;
  let expectedLastIso = '';
  if (reply.official) {
    expectedLastIso = lastIso;
  } else if (Number.isFinite(Date.parse(reply.generatedAt))) {
    const clinicalToday = getClinicalCalendarDateISO(new Date(reply.generatedAt));
    if (clinicalToday >= firstIso) {
      expectedLastIso = clinicalToday < lastIso ? clinicalToday : lastIso;
    }
  }
  if (expectedLastIso) {
    const expectedDayNum = Number(expectedLastIso.slice(8, 10));
    for (let d = 1; d <= expectedDayNum; d += 1) {
      const iso = `${reply.month}-${String(d).padStart(2, '0')}`;
      if (!(iso in reply.days)) missing.add(iso);
    }
  }
  for (const date of Object.keys(reply.days).sort()) {
    if (!date.startsWith(monthPrefix) || !present.has(date)) {
      missing.add(date);
      continue;
    }
    const status = reply.days[date];
    if (!status) {
      missing.add(date);
      continue;
    }
    const totals = cudyrReportTotals(rowsByDate.get(date) || []);
    if (
      totals.eligible !== Number(status.eligible || 0) ||
      totals.categorized !== Number(status.categorized || 0) ||
      totals.review !== Number(status.review || 0) ||
      totals.excluded !== Number(status.excluded || 0)
    ) {
      missing.add(date);
    }
  }
  return [...missing].sort();
};

export const hasProjectionContentMismatch = async (
  v3Reply: CudyrMonthProjectionV3Reply,
  merged: CudyrReportDataset,
  check: () => void
): Promise<boolean> => {
  if (missingDatesInProjection(v3Reply, merged).length > 0) return true;
  for (const [date, status] of Object.entries(v3Reply.days)) {
    const ok = await cudyrDayMatchesClientContentDigest(merged, date, status?.contentDigest);
    check();
    if (!ok) return true;
  }
  return false;
};

/**
 * Merges an incremental Policy v3 server projection reply with an optional cached month dataset.
 * Never mutates `previous`. Synchronizes per-day approvals, mutable record versions, and issues.
 */
export const mergeCudyrMonthProjection = (
  month: string,
  reply: CudyrMonthProjectionV3Reply,
  previous?: CudyrReportDataset & { cacheVerificationRequired?: boolean }
): CudyrReportDataset => {
  const monthFrom = `${month}-01`;
  const allDates = Object.keys(reply.days).sort();
  const monthTo = allDates.at(-1) || lastDayOfMonth(month);
  // R30-03 & R31-04: Validate `reply.official` metadata strictly (non-empty version AND real
  // ISO-8601 calendar timestamp) across BOTH `unchanged` and `delta`/`full` replies!
  const hasValidReplyOfficial = Boolean(
    reply.official &&
    isValidOfficialVersionString(reply.official.version) &&
    isValidStrictIsoTimestamp(reply.official.savedAt)
  );
  const invalidReplyOfficial = Boolean(reply.official && !hasValidReplyOfficial);
  const invalidOfficialIssue = 'El cierre oficial recibido está incompleto; vuelva a consultar.';
  const monthIssues = invalidReplyOfficial
    ? [...new Set([...(reply.monthIssues || []), invalidOfficialIssue])]
    : [...new Set(reply.monthIssues || [])];
  const sanitizeCoverage = (list: CudyrReportDayCoverage[]) =>
    invalidReplyOfficial ? list.map(({ reconstructionApproval: _dropped, ...rest }) => rest) : list;
  const finalDayStatuses = invalidReplyOfficial
    ? Object.fromEntries(
        Object.entries(reply.days).map(([d, st]) => {
          const { approved: _dropped, ...rest } = st;
          return [d, rest];
        })
      )
    : reply.days;

  if (
    reply.state === 'unchanged' &&
    previous &&
    previous.policyVersion === 3 &&
    previous.from === monthFrom &&
    hasAllCoverageDates(allDates, previous)
  ) {
    const dayIssues = previous.dayIssues || {};
    const combinedIssues = [
      ...new Set([...monthIssues, ...allDates.flatMap(date => dayIssues[date] || [])]),
    ];
    // R5-09: Never rehabilitate a previously invalidated audit via a control `unchanged` reply.
    const preserveFullEvidence = Boolean(
      !invalidReplyOfficial && previous.fullEvidenceLoaded && !previous.cacheVerificationRequired
    );
    return {
      ...previous,
      policyVersion: 3,
      monthRevision: reply.revision,
      ...(reply.reviewRevision !== undefined
        ? { reviewRevision: reply.reviewRevision }
        : previous.reviewRevision !== undefined
          ? { reviewRevision: previous.reviewRevision }
          : {}),
      generatedAt: reply.generatedAt,
      coverage: sanitizeCoverage(
        previous.coverage
          .filter(day => day.date in reply.days)
          .map(day => syncDayCoverageWithStatus(day, reply.days[day.date]))
      ),
      dayStatuses: finalDayStatuses,
      monthIssues,
      dayIssues,
      issues: combinedIssues.length ? combinedIssues : previous.issues,
      fullEvidenceLoaded: preserveFullEvidence,
      ...(preserveFullEvidence ? {} : { observations: [], captures: [], dischargeAudit: [] }),
      ...(hasValidReplyOfficial && reply.official
        ? {
            officialSnapshot: {
              version: reply.official.version.trim(),
              savedAt: reply.official.savedAt.trim(),
            },
          }
        : { officialSnapshot: undefined }),
      readIncomplete: reply.readIncomplete || invalidReplyOfficial,
    };
  }

  const changedByDate = new Map(reply.changedDays.map(day => [day.date, day]));
  const removed = new Set(reply.removedDates || []);
  const prevRowsByDate = new Map<string, CudyrReportRow[]>();
  const prevCoverageByDate = new Map<string, CudyrReportDayCoverage>();
  const prevArchiveByDate = new Map<string, CudyrArchivedDayCoverage>();
  const prevExclusionsByDate = new Map<string, CudyrDailyExclusion[]>();
  const prevDayIssuesByDate = new Map<string, string[]>();

  if (previous && previous.policyVersion === 3 && previous.from === monthFrom) {
    for (const row of previous.rows) {
      if (removed.has(row.date)) continue;
      const list = prevRowsByDate.get(row.date) || [];
      list.push(row);
      prevRowsByDate.set(row.date, list);
    }
    for (const day of previous.coverage) {
      if (!removed.has(day.date)) prevCoverageByDate.set(day.date, day);
    }
    for (const arch of previous.archivedCoverage || []) {
      if (!removed.has(arch.date)) prevArchiveByDate.set(arch.date, arch);
    }
    for (const excl of previous.exclusions || []) {
      if (removed.has(excl.date)) continue;
      const list = prevExclusionsByDate.get(excl.date) || [];
      list.push(excl);
      prevExclusionsByDate.set(excl.date, list);
    }
    for (const [date, list] of Object.entries(previous.dayIssues || {})) {
      if (!removed.has(date) && list.length) prevDayIssuesByDate.set(date, list);
    }
  }

  const rows: CudyrReportRow[] = [];
  const coverage: CudyrReportDayCoverage[] = [];
  const archivedCoverage: CudyrArchivedDayCoverage[] = [];
  const exclusions: CudyrDailyExclusion[] = [];
  const dayIssues: Record<string, string[]> = {};
  const issues: string[] = [...monthIssues];

  for (const date of allDates) {
    const status = reply.days[date];
    const updated = changedByDate.get(date);
    if (updated) {
      rows.push(...updated.rows);
      coverage.push(syncDayCoverageWithStatus(updated.coverage, status));
      archivedCoverage.push(updated.archive);
      exclusions.push(...updated.exclusions);
      if (updated.issues.length) {
        dayIssues[date] = [...updated.issues];
        issues.push(...updated.issues);
      }
    } else {
      rows.push(...(prevRowsByDate.get(date) || []));
      const cov = prevCoverageByDate.get(date);
      if (cov) {
        coverage.push(syncDayCoverageWithStatus(cov, status));
      }
      const arch = prevArchiveByDate.get(date);
      if (arch) archivedCoverage.push(arch);
      exclusions.push(...(prevExclusionsByDate.get(date) || []));
      const priorIssues = prevDayIssuesByDate.get(date);
      if (priorIssues?.length) {
        dayIssues[date] = [...priorIssues];
        issues.push(...priorIssues);
      }
    }
  }

  const correctionsFromRows = [
    ...new Map(
      rows
        .filter(r => r.correction?.clinicalEpisodeId)
        .map(r => [r.correction!.clinicalEpisodeId, r.correction!])
    ).values(),
  ];

  const fullEvidenceLoaded = Boolean(reply.evidence) && !reply.readIncomplete;
  const finalCoverage = sanitizeCoverage(coverage);

  return {
    schemaVersion: 1,
    policyVersion: 3,
    monthRevision: reply.revision,
    ...(reply.reviewRevision !== undefined ? { reviewRevision: reply.reviewRevision } : {}),
    from: monthFrom,
    to: monthTo,
    generatedAt: reply.generatedAt,
    rows: rows.sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key)),
    coverage: finalCoverage.sort((a, b) => a.date.localeCompare(b.date)),
    archivedCoverage: archivedCoverage.sort((a, b) => a.date.localeCompare(b.date)),
    dayStatuses: finalDayStatuses,
    exclusions,
    observations: reply.evidence?.observations ?? previous?.observations ?? [],
    captures: reply.evidence?.captures ?? previous?.captures ?? [],
    corrections: reply.evidence?.corrections ?? correctionsFromRows,
    dischargeAudit: reply.evidence?.dischargeAudit ?? previous?.dischargeAudit ?? [],
    monthIssues,
    dayIssues,
    issues: [...new Set(issues)],
    fullEvidenceLoaded: invalidReplyOfficial ? false : fullEvidenceLoaded,
    ...(hasValidReplyOfficial && reply.official
      ? {
          officialSnapshot: {
            version: reply.official.version.trim(),
            savedAt: reply.official.savedAt.trim(),
          },
        }
      : {}),
    readIncomplete: reply.readIncomplete || invalidReplyOfficial,
  };
};

const LOCAL_PENDING_INCOMPLETE_ISSUE =
  'Pendientes de este dispositivo: lectura incompleta. Vuelva a cargar el período.';

export const markLocalPendingReadIncomplete = (
  dataset: CudyrReportDataset
): CudyrReportDataset => ({
  ...dataset,
  localPendingApplied: true,
  readIncomplete: true,
  ...(dataset.monthIssues !== undefined
    ? { monthIssues: [...new Set([...dataset.monthIssues, LOCAL_PENDING_INCOMPLETE_ISSUE])] }
    : {}),
  issues: [...new Set([...dataset.issues, LOCAL_PENDING_INCOMPLETE_ISSUE])],
});

/**
 * Ephemeral author-local overlay for unpersisted offline CUDYR items.
 * Never mutates the cached shared server projection, blocks approval while unsaved items exist,
 * and never turns a server-conforme day into a new Eloísa fetch.
 */
export const applyLocalPendingCudyrOverlay = (
  dataset: CudyrReportDataset,
  pending: ReadonlyArray<{
    clinicalEpisodeId: string;
    dates: string[];
    contextUnknownBefore?: string;
  }>
): CudyrReportDataset => {
  if (!pending.length || dataset.officialSnapshot) return dataset;
  // R6-16 & R13-02: Preserve official-month immutability inside multi-month slices, AND
  // conservatively flag episodes whose queued capture lacks local movement context!
  const protectedOfficialMonths = new Set(dataset.officialMonths || []);
  const pendingPairs = new Set<string>();
  const pendingDates = new Set<string>();
  const matchedPairs = new Set<string>();
  const unknownContextUnmatchedDates = new Set<string>();
  for (const item of pending) {
    for (const date of item.dates) {
      if (
        date >= dataset.from &&
        date <= dataset.to &&
        !protectedOfficialMonths.has(date.slice(0, 7))
      ) {
        if (item.clinicalEpisodeId) pendingPairs.add(`${date}:${item.clinicalEpisodeId}`);
        pendingDates.add(date);
      }
    }
    if (item.contextUnknownBefore && item.contextUnknownBefore >= dataset.from) {
      if (item.clinicalEpisodeId) {
        for (const row of dataset.rows) {
          if (
            row.clinicalEpisodeId === item.clinicalEpisodeId &&
            row.date >= dataset.from &&
            row.date <= dataset.to &&
            row.date <= item.contextUnknownBefore &&
            !protectedOfficialMonths.has(row.date.slice(0, 7))
          ) {
            pendingPairs.add(`${row.date}:${item.clinicalEpisodeId}`);
            pendingDates.add(row.date);
          }
        }
      } else {
        for (const cov of dataset.coverage) {
          if (
            cov.date >= dataset.from &&
            cov.date <= dataset.to &&
            cov.date <= item.contextUnknownBefore &&
            !protectedOfficialMonths.has(cov.date.slice(0, 7))
          ) {
            pendingDates.add(cov.date);
            unknownContextUnmatchedDates.add(cov.date);
          }
        }
      }
    }
  }
  if (!pendingDates.size) return dataset;

  const rows = dataset.rows.map(row => {
    if (protectedOfficialMonths.has(row.date.slice(0, 7))) return row;
    const pairKey = row.clinicalEpisodeId ? `${row.date}:${row.clinicalEpisodeId}` : '';
    if (!pairKey || !pendingPairs.has(pairKey)) return row;
    matchedPairs.add(pairKey);
    if (row.cudyrStatus === 'por_revisar' || row.cudyrStatus === 'guardado_pendiente') {
      return row;
    }
    return {
      ...row,
      cudyrStatus: 'guardado_pendiente' as const,
      warnings: row.warnings.includes('Guardado pendiente en este dispositivo.')
        ? row.warnings
        : [...row.warnings, 'Guardado pendiente en este dispositivo.'],
    };
  });

  // P1-G, R4-13, R6-16 & R13-02: Even if a locally queued pending item's episode is not yet
  // reflected in `dataset.rows`, mark its date non-approvable AND record the issue in `dayIssues`.
  const unmatchedDates = new Set<string>(unknownContextUnmatchedDates);
  for (const item of pending) {
    for (const date of item.dates) {
      if (
        date < dataset.from ||
        date > dataset.to ||
        protectedOfficialMonths.has(date.slice(0, 7))
      ) {
        continue;
      }
      if (!item.clinicalEpisodeId || !matchedPairs.has(`${date}:${item.clinicalEpisodeId}`)) {
        unmatchedDates.add(date);
      }
    }
  }
  const hasUnmatchedPending = unmatchedDates.size > 0;

  const dayStatuses = dataset.dayStatuses ? { ...dataset.dayStatuses } : undefined;
  if (dayStatuses) {
    for (const date of pendingDates) {
      const existing = dayStatuses[date];
      if (!existing) continue;
      dayStatuses[date] = {
        ...existing,
        state: existing.state === 'open' ? 'open' : 'pending',
        reason: 'local_unsaved',
        archiveState: existing.state === 'open' ? 'open' : 'pending',
        approvable: false,
      };
    }
  }

  const archivedCoverage = dataset.archivedCoverage?.map(arch =>
    pendingDates.has(arch.date) && arch.state !== 'open'
      ? { ...arch, state: 'pending' as const, reason: 'Guardado pendiente en este dispositivo.' }
      : arch
  );

  const unmatchedIssue = 'Guardado pendiente en este dispositivo sin reflejar aún en el informe.';
  const dayIssues =
    hasUnmatchedPending && dataset.dayIssues !== undefined
      ? { ...dataset.dayIssues }
      : dataset.dayIssues;
  if (hasUnmatchedPending && dayIssues) {
    for (const date of unmatchedDates) {
      const list = dayIssues[date] ? [...dayIssues[date]] : [];
      if (!list.includes(unmatchedIssue)) list.push(unmatchedIssue);
      dayIssues[date] = list;
    }
  }
  const issues =
    hasUnmatchedPending && !dataset.issues.includes(unmatchedIssue)
      ? [...dataset.issues, unmatchedIssue]
      : dataset.issues;

  return {
    ...dataset,
    rows,
    issues,
    ...(dayIssues !== undefined ? { dayIssues } : {}),
    localPendingApplied: true,
    ...(dayStatuses ? { dayStatuses } : {}),
    ...(archivedCoverage ? { archivedCoverage } : {}),
  };
};

/**
 * Joins 1..3 per-month sliced CUDYR datasets into a single range dataset while preserving
 * per-month revisions, per-day issues (`dayIssues`) and global `monthIssues` (R4-08, R5-16).
 */
export const combineCudyrMonthParts = (
  resolvedParts: CudyrReportDataset[],
  months: string[],
  from: string,
  to: string,
  isReadIncomplete: (dataset: CudyrReportDataset) => boolean
): CudyrReportDataset => {
  if (resolvedParts.length === 1) return resolvedParts[0]!;
  const monthRevisions: Record<string, number> = {};
  const officialMonths: string[] = [];
  const officialMonthVersions: Record<string, string> = {};
  const combinedDayIssues: Record<string, string[]> = {};
  const combinedMonthIssues: string[] = [];
  resolvedParts.forEach((p, idx) => {
    const m = months[idx]!;
    if (p.policyVersion === 3 && typeof p.monthRevision === 'number') {
      monthRevisions[m] = p.monthRevision;
    }
    if (p.officialSnapshot) {
      officialMonths.push(m);
      if (p.officialSnapshot.version) officialMonthVersions[m] = p.officialSnapshot.version;
    } else if (p.officialMonths?.length) {
      officialMonths.push(...p.officialMonths);
      if (p.officialMonthVersions) Object.assign(officialMonthVersions, p.officialMonthVersions);
    }
    if (p.dayIssues) {
      for (const [d, list] of Object.entries(p.dayIssues)) {
        if (!list.length) continue;
        combinedDayIssues[d] = [...new Set([...(combinedDayIssues[d] || []), ...list])];
      }
    }
    if (p.monthIssues?.length) {
      combinedMonthIssues.push(...p.monthIssues);
    }
  });
  const uniqueOfficialMonths = [...new Set(officialMonths)].sort();
  return {
    schemaVersion: 1 as const,
    policyVersion: 3 as const,
    ...(Object.keys(monthRevisions).length ? { monthRevisions } : {}),
    ...(uniqueOfficialMonths.length ? { officialMonths: uniqueOfficialMonths } : {}),
    ...(Object.keys(officialMonthVersions).length ? { officialMonthVersions } : {}),
    from,
    to,
    generatedAt: resolvedParts
      .map(p => p.generatedAt)
      .sort()
      .at(-1)!,
    rows: resolvedParts
      .flatMap(p => p.rows)
      .sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key)),
    coverage: resolvedParts.flatMap(p => p.coverage).sort((a, b) => a.date.localeCompare(b.date)),
    archivedCoverage: resolvedParts
      .flatMap(p => p.archivedCoverage || [])
      .sort((a, b) => a.date.localeCompare(b.date)),
    dayStatuses: Object.assign({}, ...resolvedParts.map(p => p.dayStatuses || {})),
    exclusions: resolvedParts.flatMap(p => p.exclusions || []),
    observations: [
      ...new Map(resolvedParts.flatMap(p => p.observations).map(item => [item.id, item])).values(),
    ],
    captures: [
      ...new Map(resolvedParts.flatMap(p => p.captures).map(item => [item.id, item])).values(),
    ],
    corrections: [
      ...new Map(
        resolvedParts.flatMap(p => p.corrections).map(item => [item.clinicalEpisodeId, item])
      ).values(),
    ],
    dischargeAudit: [
      ...new Map(
        resolvedParts.flatMap(p => p.dischargeAudit).map(item => [item.id, item])
      ).values(),
    ],
    dayIssues: combinedDayIssues,
    monthIssues: [...new Set(combinedMonthIssues)],
    issues: [...new Set(resolvedParts.flatMap(p => p.issues))],
    fullEvidenceLoaded: resolvedParts.every(p =>
      Boolean(p.fullEvidenceLoaded || (p.policyVersion !== 3 && p.officialSnapshot))
    ),
    readIncomplete: resolvedParts.some(p => isReadIncomplete(p)),
  };
};
