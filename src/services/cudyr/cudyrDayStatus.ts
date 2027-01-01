import { cudyrApplicationClosesAt } from '@/domain/cudyr/cudyrPending';
import type {
  CudyrDayPendingReason,
  CudyrDayStatusSummary,
  CudyrReportDayCoverage,
  CudyrReportRow,
} from '@/types/domain/cudyrReport';
import { createCudyrCaptureCheck, type CudyrArchiveDay } from './cudyrArchiveCoverage';
import { cudyrCensusAccepted } from './cudyrCensusApproval';
import { cudyrReportTotals } from './cudyrReportModel';
import type { CudyrCaptureReceipt } from '@/types/domain/cudyrCapture';

export interface PartitionedCudyrIssues {
  dayIssuesByDate: Map<string, string[]>;
  globalIssues: string[];
}

const ISO_DAY_PATTERN = /\b(20\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))\b/g;

/**
 * Separates day-scoped reconciliation/verification issues (mentioning a YYYY-MM-DD in `dates`)
 * from global archive/transport issues so a localized issue on one day never blocks another day.
 */
export const partitionCudyrIssuesByDate = (
  issues: readonly string[] | undefined,
  validDates?: ReadonlySet<string>
): PartitionedCudyrIssues => {
  const dayIssuesByDate = new Map<string, string[]>();
  const globalIssues: string[] = [];
  for (const raw of [...new Set((issues || []).filter(Boolean))]) {
    const issue = String(raw);
    const matchedDates: string[] = [];
    for (const match of issue.matchAll(ISO_DAY_PATTERN)) {
      const candidate = match[1];
      if (!candidate) continue;
      if (!validDates || validDates.has(candidate)) matchedDates.push(candidate);
    }
    if (matchedDates.length > 0) {
      for (const date of [...new Set(matchedDates)]) {
        const list = dayIssuesByDate.get(date) || [];
        list.push(issue);
        dayIssuesByDate.set(date, list);
      }
    } else {
      globalIssues.push(issue);
    }
  }
  return { dayIssuesByDate, globalIssues };
};

export interface ClassifyCudyrDayInput {
  date: string;
  rows: readonly CudyrReportRow[];
  coverage?: CudyrReportDayCoverage;
  archive: CudyrArchiveDay;
  captures?: readonly CudyrCaptureReceipt[];
  captureCheck?: ReturnType<typeof createCudyrCaptureCheck>;
  issues?: readonly string[];
  now: Date;
  hasLocalPending?: boolean;
}

const hasRowIdentityConflict = (rows: readonly CudyrReportRow[]): boolean =>
  rows.some(
    row =>
      row.eligibility !== 'no_elegible' &&
      (row.cudyrStatus === 'por_revisar' ||
        row.monthlyEvidence?.state === 'conflict' ||
        row.contextSource === 'eloisa_monthly_report')
  );

/**
 * Classifies one clinical day into the 3-state Policy v3 lifecycle (`open`, `pending`, `conforme`).
 * `conforme` does NOT require 100% compliance: a confirmed absence is a settled, final answer.
 * `needsEloisa` stays independent of `reason` so non-Eloísa blockers never trigger wasted fetches.
 */
export const classifyCudyrDay = ({
  date,
  rows,
  coverage,
  archive,
  captures,
  captureCheck,
  issues = [],
  now,
  hasLocalPending = false,
}: ClassifyCudyrDayInput): CudyrDayStatusSummary => {
  const cutoff = cudyrApplicationClosesAt(date);
  const closed = now.getTime() >= cutoff;
  const totals = cudyrReportTotals(rows as CudyrReportRow[]);
  const censusAccepted = cudyrCensusAccepted(coverage);
  const identityConflict = hasRowIdentityConflict(rows);
  const relevantRows = rows.filter(row => row.eligibility !== 'no_elegible');

  let needsEloisa = false;
  if (closed && coverage?.state === 'disponible' && !issues.length && archive.state === 'pending') {
    if (captureCheck || captures) {
      const complete =
        captureCheck ?? createCudyrCaptureCheck(captures as CudyrCaptureReceipt[], now);
      needsEloisa = relevantRows.some(
        row =>
          row.cudyrStatus !== 'por_revisar' &&
          row.monthlyEvidence?.state !== 'conflict' &&
          row.contextSource !== 'eloisa_monthly_report' &&
          !complete(row, cutoff)
      );
    } else {
      needsEloisa = relevantRows.some(
        row =>
          row.cudyrStatus !== 'por_revisar' &&
          row.monthlyEvidence?.state !== 'conflict' &&
          row.contextSource !== 'eloisa_monthly_report' &&
          !(row.monthlyEvidence && ['found', 'absent'].includes(row.monthlyEvidence.state))
      );
    }
  }

  const approvable =
    closed &&
    coverage?.state === 'disponible' &&
    archive.state === 'complete' &&
    totals.review === 0 &&
    !identityConflict &&
    issues.length === 0;

  if (!closed) {
    return {
      date,
      state: 'open',
      ...(hasLocalPending ? { reason: 'local_unsaved' as const } : {}),
      archiveState: 'open',
      censusAccepted,
      approvable: false,
      needsEloisa: false,
      eligible: totals.eligible,
      categorized: totals.categorized,
      review: totals.review,
      excluded: totals.excluded,
    };
  }

  let reason: CudyrDayPendingReason | undefined;
  if (!coverage || coverage.state !== 'disponible' || !censusAccepted) {
    reason = 'census_missing';
  } else if (identityConflict) {
    reason = 'identity_conflict';
  } else if (totals.review > 0 || issues.length > 0) {
    reason = 'eligibility_review';
  } else if (archive.state !== 'complete') {
    reason = 'missing_eloisa';
  } else if (hasLocalPending) {
    reason = 'local_unsaved';
  }

  return {
    date,
    state: reason ? 'pending' : 'conforme',
    ...(reason ? { reason } : {}),
    archiveState: archive.state,
    censusAccepted,
    approvable,
    needsEloisa,
    eligible: totals.eligible,
    categorized: totals.categorized,
    review: totals.review,
    excluded: totals.excluded,
  };
};

export {
  canonicalJsonStringify,
  sha256CanonicalHex,
  cudyrDayClientContentDigest,
  cudyrDayMatchesClientContentDigest,
  cudyrDayV3Fingerprint,
} from './cudyrDayFingerprint';
