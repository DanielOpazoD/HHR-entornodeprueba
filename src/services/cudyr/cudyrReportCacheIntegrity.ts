import type { CudyrReportDataset } from '@/types/domain/cudyrReport';
import { cudyrDayMatchesClientContentDigest } from './cudyrDayFingerprint';
import { cudyrReportTotals } from './cudyrReportModel';
import { type MonthWatermark, restoreMonthWatermarks } from './cudyrReportCacheWatermarks';

/** Older payloads had no separate read flag: retain their conservative issue handling. */
export const cudyrReportReadIncomplete = (report: CudyrReportDataset) =>
  (report.readIncomplete ?? Boolean(report.issues.length)) ||
  report.coverage.some(day => day.state === 'error');

/** A displayed copy is not necessarily verified enough for export or supplemental reads. */
export const cudyrReportIsVerified = (
  report: CudyrReportDataset | null | undefined,
  busy: boolean,
  error: string,
  coverage = report?.coverage || []
): boolean =>
  Boolean(
    report &&
    !busy &&
    !error &&
    !report.readViewSnapshot &&
    !report.issues.length &&
    !report.readIncomplete &&
    !coverage.some(day => day.state === 'error')
  );

/** R11-10 & R12-11: Fast synchronous 64-bit integrity tag covering ALL clinical rows AND audit evidence arrays on `sessionStorage` restore. */
export const syncReportIntegrityTag = (report: CudyrReportDataset): string => {
  const text = JSON.stringify([
    report.from,
    report.to,
    report.policyVersion ?? 0,
    report.monthRevision ?? null,
    report.monthRevisions ?? null,
    report.reviewRevision ?? null,
    report.officialSnapshot ?? null,
    report.officialMonths ?? null,
    report.officialMonthVersions ?? null,
    report.fullEvidenceLoaded ?? false,
    report.rows,
    report.coverage,
    report.archivedCoverage ?? null,
    report.dayStatuses ?? null,
    report.exclusions ?? null,
    report.observations,
    report.captures,
    report.corrections,
    report.dischargeAudit,
    report.issues,
    report.monthIssues ?? null,
    report.dayIssues ?? null,
  ]);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193);
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
};

/** R9-13 & R10-13: Rejects truncated, extra-row, or count-skewed Policy v3 cached reports using canonical `cudyrReportTotals`. */
export const isConsistentV3CachedReport = (report: CudyrReportDataset): boolean => {
  if (report.policyVersion !== 3 || !report.dayStatuses) return true;
  const rowsByDate = new Map<string, CudyrReportDataset['rows']>();
  for (const row of report.rows) {
    if (!row || typeof row !== 'object' || typeof row.date !== 'string') return false;
    const list = rowsByDate.get(row.date);
    if (list) list.push(row);
    else rowsByDate.set(row.date, [row]);
  }
  for (const [date, status] of Object.entries(report.dayStatuses)) {
    if (!status || typeof status !== 'object') return false;
    const totals = cudyrReportTotals(rowsByDate.get(date) || []);
    if (
      totals.eligible !== Number(status.eligible || 0) ||
      totals.categorized !== Number(status.categorized || 0) ||
      totals.review !== Number(status.review || 0) ||
      totals.excluded !== Number(status.excluded || 0)
    ) {
      return false;
    }
  }
  return true;
};

export const monthsSpannedByRange = (from: string, to: string): string[] => {
  const startMonth = from.slice(0, 7);
  const endMonth = to.slice(0, 7);
  if (startMonth === endMonth) return [startMonth];
  const out: string[] = [];
  let [y = 0, m = 0] = startMonth.split('-').map(Number);
  const [ey = 0, em = 0] = endMonth.split('-').map(Number);
  while (y < ey || (y === ey && m <= em)) {
    out.push(`${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    if (out.length > 6) break;
  }
  return out;
};

/**
 * R13-03 & R13-08: Strips official snapshot AND per-day derived approval markers
 * (`coverage[].reconstructionApproval` and `dayStatuses[].approved`) for `invalidatedMonth`
 * (or all months when `'*'`) so withdrawn officiality never leaves stale UI badges behind.
 */
export const restoreSeqMap = (raw: unknown, target: Map<string, number>): number => {
  let maxSeq = 0;
  if (!raw || typeof raw !== 'object') return maxSeq;
  for (const [m, seqVal] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof seqVal === 'number' && Number.isFinite(seqVal) && seqVal > 0) {
      target.set(m, seqVal);
      if (seqVal > maxSeq) maxSeq = seqVal;
    }
  }
  return maxSeq;
};

/** R6-11, R11-10, R12-11, R13-03 & R14-03: Validates & hydrates persisted sessionStorage reports and invalidation generations. */
export const restoreSessionCacheState = <
  T extends CudyrReportDataset & { cacheVerificationRequired?: boolean; storedSeq?: number },
>(
  storageKey: string,
  scope: string,
  target: {
    seq: number;
    evidenceInvalidationSeq: Map<string, number>;
    v2EvictedSeq: Map<string, number>;
    explicitEvictionSeq: Map<string, number>;
    incompleteSeq: Map<string, number>;
    fullRevalidationSeq: Map<string, number>;
    monthWatermarks: Map<string, MonthWatermark>;
    reports: Map<string, T>;
  }
): void => {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
    if (saved?.scope !== scope || !Array.isArray(saved.reports)) return;
    // R28-05: Restore persisted global monotonic `seq` alongside all invalidation maps so
    // `seq` NEVER regresses across session restores (even after `requireVerification()`).
    const restoredGlobalSeq =
      typeof saved.seq === 'number' && Number.isInteger(saved.seq) && saved.seq >= 0
        ? saved.seq
        : 0;
    let maxRestoredSeq = Math.max(
      restoredGlobalSeq,
      restoreSeqMap(saved.evidenceInvalidationSeq, target.evidenceInvalidationSeq),
      restoreSeqMap(saved.v2EvictedSeq, target.v2EvictedSeq),
      restoreSeqMap(saved.explicitEvictionSeq, target.explicitEvictionSeq),
      restoreSeqMap(saved.incompleteSeq, target.incompleteSeq),
      restoreSeqMap(saved.fullRevalidationSeq, target.fullRevalidationSeq),
      restoreMonthWatermarks(saved.monthWatermarks, target.monthWatermarks)
    );
    const savedTags = Array.isArray(saved.tags) ? saved.tags : null;
    for (let idx = 0; idx < saved.reports.length; idx += 1) {
      const report = saved.reports[idx] as T | undefined;
      if (
        !report ||
        report.schemaVersion !== 1 ||
        typeof report.from !== 'string' ||
        typeof report.to !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(report.from) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(report.to) ||
        !Number.isFinite(Date.parse(report.loadedAt || report.generatedAt)) ||
        !Array.isArray(report.rows) ||
        !Array.isArray(report.coverage) ||
        !Array.isArray(report.captures) ||
        !Array.isArray(report.observations) ||
        !Array.isArray(report.issues) ||
        !Array.isArray(report.corrections) ||
        !Array.isArray(report.dischargeAudit) ||
        ![report.rows, report.coverage, report.captures, report.observations].every(entries =>
          entries.every((item: unknown) => item && typeof item === 'object')
        ) ||
        !isConsistentV3CachedReport(report) ||
        !(report.policyVersion === 3
          ? Boolean(savedTags && savedTags[idx] === syncReportIntegrityTag(report))
          : !savedTags ||
            savedTags[idx] === undefined ||
            savedTags[idx] === syncReportIntegrityTag(report))
      ) {
        continue;
      }
      if (typeof report.storedSeq === 'number' && report.storedSeq > maxRestoredSeq) {
        maxRestoredSeq = report.storedSeq;
      }
      const reportSeq = typeof report.storedSeq === 'number' ? report.storedSeq : 0;
      const spannedOnRestore = monthsSpannedByRange(report.from, report.to);
      const invalidatedOnRestore = spannedOnRestore.some(
        m =>
          (target.evidenceInvalidationSeq.get(m) ?? 0) > reportSeq ||
          (target.evidenceInvalidationSeq.get('*') ?? 0) > reportSeq
      );
      const incompleteRestoredMonths = spannedOnRestore.filter(
        m =>
          (target.incompleteSeq.get(m) ?? 0) > reportSeq ||
          (target.fullRevalidationSeq.get(m) ?? 0) > reportSeq ||
          (target.fullRevalidationSeq.get('*') ?? 0) > reportSeq
      );
      let restoredReport: T =
        invalidatedOnRestore && report.fullEvidenceLoaded
          ? {
              ...report,
              fullEvidenceLoaded: false,
              observations: [],
              captures: [],
              dischargeAudit: [],
              cacheVerificationRequired: true,
            }
          : report;
      for (const im of incompleteRestoredMonths) {
        restoredReport = {
          ...(stripDatasetOfficialApproval(restoredReport, im) as T),
          fullEvidenceLoaded: false,
          observations: [],
          captures: [],
          dischargeAudit: [],
          cacheVerificationRequired: true,
        };
      }
      target.reports.set(`${report.from}:${report.to}`, restoredReport);
    }
    target.seq = maxRestoredSeq;
  } catch {
    /* An unavailable or invalid local cache must not block Firebase reads. */
  }
};

export const stripDatasetOfficialApproval = (
  dataset: CudyrReportDataset,
  invalidatedMonth: string
): CudyrReportDataset => {
  const isAll = invalidatedMonth === '*';
  const isSingleMonth = dataset.from.slice(0, 7) === dataset.to.slice(0, 7);
  const remainingOfficial = dataset.officialMonths?.filter(m => !isAll && m !== invalidatedMonth);
  const remainingVersions = dataset.officialMonthVersions
    ? Object.fromEntries(
        Object.entries(dataset.officialMonthVersions).filter(
          ([m]) => !isAll && m !== invalidatedMonth
        )
      )
    : undefined;
  const coverage = dataset.coverage.map(day => {
    if (!day.reconstructionApproval) return day;
    if (!isAll && day.date.slice(0, 7) !== invalidatedMonth) return day;
    const { reconstructionApproval: _removed, ...rest } = day;
    return rest;
  });
  const dayStatuses = dataset.dayStatuses
    ? Object.fromEntries(
        Object.entries(dataset.dayStatuses).map(([date, status]) => {
          if (!status.approved || (!isAll && date.slice(0, 7) !== invalidatedMonth)) {
            return [date, status];
          }
          const { approved: _removed, ...rest } = status;
          return [date, rest];
        })
      )
    : undefined;
  return {
    ...dataset,
    ...(isAll || isSingleMonth ? { officialSnapshot: undefined } : {}),
    officialMonths: remainingOfficial?.length ? remainingOfficial : undefined,
    officialMonthVersions:
      remainingVersions && Object.keys(remainingVersions).length ? remainingVersions : undefined,
    coverage,
    ...(dayStatuses ? { dayStatuses } : {}),
  };
};

export const stripDatasetEvidenceAndApprovals = (
  dataset: CudyrReportDataset,
  months: string | readonly string[],
  issue?: string
): CudyrReportDataset => {
  const list = typeof months === 'string' ? [months] : months;
  const stripped = list.reduce((acc, m) => stripDatasetOfficialApproval(acc, m), dataset);
  return {
    ...stripped,
    fullEvidenceLoaded: false,
    observations: [],
    captures: [],
    dischargeAudit: [],
    readIncomplete: true,
    ...(issue
      ? {
          ...(stripped.monthIssues !== undefined
            ? { monthIssues: [...new Set([...stripped.monthIssues, issue])] }
            : {}),
          issues: [...new Set([...stripped.issues, issue])],
        }
      : {}),
  };
};

export type CachedReportEntry = CudyrReportDataset & {
  cacheVerificationRequired?: boolean;
  readStartedAt?: string;
  indicatorSyncAt?: string;
  storedSeq?: number;
};

/**
 * P1-F, R3-07, R4-08, R4-09, R5-11 & R21-01: Finds any strictly newer cached report
 * (single-month OR combined spanning entry, protecting against single-month LRU eviction)
 * that supersedes an incoming Policy v3 projection for `targetMonth`.
 */
export const findHigherCachedReportForMonth = (
  reports: Iterable<CachedReportEntry>,
  incoming: CudyrReportDataset,
  targetMonth: string,
  incomingRevision: number,
  startedAtSeq?: number
): CachedReportEntry | undefined => {
  const isSingleMonth = incoming.from.slice(0, 7) === incoming.to.slice(0, 7);
  const incomingGeneratedAt = incoming.generatedAt;
  const incomingHasOfficial = isSingleMonth
    ? Boolean(incoming.officialSnapshot)
    : Boolean(incoming.officialMonths?.includes(targetMonth));
  const incomingOffVer = isSingleMonth
    ? incoming.officialSnapshot?.version
    : incoming.officialMonthVersions?.[targetMonth];
  let newestHigher: CachedReportEntry | undefined;
  let newestHigherRev = -1;
  let newestIsSingle = false;
  for (const existing of reports) {
    const existingSingle =
      existing.from.slice(0, 7) === targetMonth && existing.to.slice(0, 7) === targetMonth;
    const existingSpans =
      existing.from.slice(0, 7) <= targetMonth && existing.to.slice(0, 7) >= targetMonth;
    if (!existingSpans) continue;
    if (existingSingle && existing.policyVersion === 2 && existing.officialSnapshot) {
      const v2WonConcurrently =
        startedAtSeq !== undefined && (existing.storedSeq ?? 0) > startedAtSeq;
      const v2FreshOfficial =
        !existing.cacheVerificationRequired &&
        startedAtSeq === undefined &&
        (!incomingGeneratedAt ||
          Date.parse(existing.officialSnapshot.savedAt) >= Date.parse(incomingGeneratedAt));
      if (v2WonConcurrently || v2FreshOfficial) return existing;
    }
    if (
      !existingSingle &&
      Boolean(existing.officialMonths?.includes(targetMonth)) &&
      existing.monthRevisions?.[targetMonth] === undefined &&
      startedAtSeq !== undefined &&
      (existing.storedSeq ?? 0) > startedAtSeq
    ) {
      return existing;
    }
    if (existing.policyVersion !== 3) continue;
    const existingRev = existingSingle
      ? existing.monthRevision
      : existing.monthRevisions?.[targetMonth];
    if (typeof existingRev !== 'number') continue;
    const existingHasOfficial = existingSingle
      ? Boolean(existing.officialSnapshot)
      : Boolean(existing.officialMonths?.includes(targetMonth));
    const existingOffVer = existingSingle
      ? existing.officialSnapshot?.version
      : existing.officialMonthVersions?.[targetMonth];
    const sameRevOfficialConflict =
      existingRev === incomingRevision &&
      (existingHasOfficial !== incomingHasOfficial || existingOffVer !== incomingOffVer) &&
      ((startedAtSeq !== undefined && (existing.storedSeq ?? 0) > startedAtSeq) ||
        (Boolean(incomingGeneratedAt) &&
          Date.parse(existing.generatedAt || '') > Date.parse(incomingGeneratedAt || '')));
    if (existingRev > incomingRevision || sameRevOfficialConflict) {
      if (
        !newestHigher ||
        existingRev > newestHigherRev ||
        (existingRev === newestHigherRev &&
          (Number(existingSingle) - Number(newestIsSingle) > 0 ||
            (existingSingle === newestIsSingle && existing.to.localeCompare(newestHigher.to) > 0)))
      ) {
        newestHigher = existing;
        newestHigherRev = existingRev;
        newestIsSingle = existingSingle;
      }
    }
  }
  return newestHigher;
};

/**
 * R18-04 & R20-04: True when any cached single-month OR combined spanning entry already
 * represents the exact policy/revision/official state of `normalizedReport` for `reportMonth`.
 */
export const reportMatchesCachedMonthState = (
  reports: Iterable<CachedReportEntry>,
  reportMonth: string,
  normalizedReport: CudyrReportDataset
): boolean => {
  for (const existing of reports) {
    if (existing.from.slice(0, 7) === reportMonth && existing.to.slice(0, 7) === reportMonth) {
      const matched =
        existing.policyVersion === normalizedReport.policyVersion &&
        (normalizedReport.policyVersion === 2
          ? existing.officialSnapshot?.version === normalizedReport.officialSnapshot?.version
          : existing.monthRevision === normalizedReport.monthRevision &&
            Boolean(existing.officialSnapshot) === Boolean(normalizedReport.officialSnapshot) &&
            (existing.officialSnapshot?.version || '') ===
              (normalizedReport.officialSnapshot?.version || ''));
      if (matched) return true;
    } else if (existing.from.slice(0, 7) <= reportMonth && existing.to.slice(0, 7) >= reportMonth) {
      const matched =
        normalizedReport.policyVersion === 2
          ? Boolean(
              existing.officialMonths?.includes(reportMonth) &&
              existing.officialMonthVersions?.[reportMonth] ===
                normalizedReport.officialSnapshot?.version
            )
          : existing.monthRevisions?.[reportMonth] === normalizedReport.monthRevision &&
            Boolean(existing.officialMonths?.includes(reportMonth)) ===
              Boolean(normalizedReport.officialSnapshot) &&
            (!normalizedReport.officialSnapshot?.version ||
              existing.officialMonthVersions?.[reportMonth] ===
                normalizedReport.officialSnapshot.version);
      if (matched) return true;
    }
  }
  return false;
};

export interface CudyrCacheInvalidationMeta {
  policyVersion?: 2 | 3;
  monthRevision?: number;
  officialVersion?: string;
  hasOfficial?: boolean;
}

/**
 * Pure reducer translating shared cache invalidation broadcasts (`evidence`, `v2_evicted`,
 * `incomplete`, `superseded`) into an updated visible dataset + user-facing error.
 */
export const reduceCudyrReportInvalidation = (
  current: CudyrReportDataset,
  invalidatedMonth: string,
  reason: 'evidence' | 'v2_evicted' | 'superseded' | 'incomplete' | 'mutation',
  meta?: CudyrCacheInvalidationMeta
): { next: CudyrReportDataset; error: string } | null => {
  const currentStartMonth = current.from.slice(0, 7);
  const currentEndMonth = current.to.slice(0, 7);
  const overlaps =
    invalidatedMonth === '*' ||
    (currentStartMonth <= invalidatedMonth && currentEndMonth >= invalidatedMonth);
  if (!overlaps) return null;
  if (reason === 'mutation') {
    return {
      error: 'Se actualizó el alta real; vuelva a consultar para habilitar la exportación.',
      next: { ...stripDatasetOfficialApproval(current, '*'), readIncomplete: true },
    };
  }
  if (reason === 'evidence') {
    const stripped = stripDatasetOfficialApproval(current, invalidatedMonth);
    return {
      error: 'Evidencia de auditoría incompleta en Firebase; vuelva a consultar.',
      next: {
        ...stripped,
        fullEvidenceLoaded: false,
        observations: [],
        captures: [],
        dischargeAudit: [],
        readIncomplete: true,
      },
    };
  }
  if (
    reason === 'v2_evicted' &&
    ((current.policyVersion === 2 && currentStartMonth === invalidatedMonth) ||
      current.officialMonths?.includes(invalidatedMonth))
  ) {
    return {
      error: 'El cierre oficial anterior fue reemplazado; vuelva a consultar.',
      next: {
        ...stripDatasetOfficialApproval(current, invalidatedMonth),
        readIncomplete: true,
      },
    };
  }
  if (reason === 'incomplete') {
    const stripped = stripDatasetOfficialApproval(current, invalidatedMonth);
    return {
      error: 'Lectura incompleta de Firebase; vuelva a consultar.',
      next: {
        ...stripped,
        ...(stripped.fullEvidenceLoaded
          ? {
              fullEvidenceLoaded: false,
              observations: [],
              captures: [],
              dischargeAudit: [],
            }
          : {}),
        readIncomplete: true,
      },
    };
  }
  if (reason === 'superseded' && meta) {
    const isSingleMonthCurrent = currentStartMonth === currentEndMonth;
    let isStale = false;
    if (isSingleMonthCurrent && currentStartMonth === invalidatedMonth) {
      if (
        current.policyVersion === 2 ||
        (current.policyVersion !== 3 && Boolean(current.officialSnapshot))
      ) {
        isStale =
          meta.policyVersion === 3 ||
          (meta.policyVersion === 2 &&
            Boolean(meta.officialVersion) &&
            meta.officialVersion !== current.officialSnapshot?.version);
      } else if (current.policyVersion === 3) {
        isStale =
          (meta.policyVersion === 2 && Boolean(meta.hasOfficial)) ||
          (meta.policyVersion === 3 &&
            ((typeof meta.monthRevision === 'number' &&
              typeof current.monthRevision === 'number' &&
              meta.monthRevision > current.monthRevision) ||
              (Boolean(current.officialSnapshot) && !meta.hasOfficial) ||
              (Boolean(current.officialSnapshot) &&
                Boolean(meta.officialVersion) &&
                current.officialSnapshot?.version !== meta.officialVersion)));
      } else {
        // R26-02: Unversioned legacy single-month reports are immediately displaced by any
        // authoritative Policy v3 or Policy v2 official observation.
        isStale =
          meta.policyVersion === 3 || (meta.policyVersion === 2 && Boolean(meta.hasOfficial));
      }
    } else if (!isSingleMonthCurrent) {
      const prevRev = current.monthRevisions?.[invalidatedMonth];
      const prevOffVer = current.officialMonthVersions?.[invalidatedMonth];
      const hadOfficialForMonth = Boolean(current.officialMonths?.includes(invalidatedMonth));
      const officialChanged =
        (hadOfficialForMonth && !meta.hasOfficial) ||
        (!hadOfficialForMonth && Boolean(meta.hasOfficial)) ||
        (Boolean(meta.officialVersion) && meta.officialVersion !== prevOffVer);
      isStale =
        officialChanged ||
        (meta.policyVersion === 3 &&
          (typeof prevRev !== 'number' ||
            (typeof meta.monthRevision === 'number' && meta.monthRevision > prevRev))) ||
        (meta.policyVersion === 2 &&
          Boolean(meta.hasOfficial) &&
          (typeof prevRev === 'number' || !hadOfficialForMonth));
    }
    if (isStale) {
      return {
        error: 'El cierre oficial o el reporte del mes cambió en Firebase; vuelva a consultar.',
        next: {
          ...stripDatasetOfficialApproval(current, invalidatedMonth),
          readIncomplete: true,
        },
      };
    }
  }
  return null;
};

/**
 * R7-10, R8-09 & R22-01: Checks whether any cached single-month OR combined entry supersedes
 * an official month `targetMonth` carried inside an incoming combined multi-month report
 * (covering newer Policy v2 versions AND concurrent Policy v3 replacements even after LRU eviction).
 */
export const findSupersedingOfficialMonthInCache = (
  reports: Iterable<CachedReportEntry>,
  incoming: CudyrReportDataset,
  targetMonth: string,
  startedAtSeq?: number
): CachedReportEntry | undefined => {
  const incomingIsV2Month = incoming.monthRevisions?.[targetMonth] === undefined;
  const incomingOffVer = incoming.officialMonthVersions?.[targetMonth] || '';
  for (const existing of reports) {
    const existingSingle =
      existing.from.slice(0, 7) === targetMonth && existing.to.slice(0, 7) === targetMonth;
    const existingSpans =
      existing.from.slice(0, 7) <= targetMonth && existing.to.slice(0, 7) >= targetMonth;
    if (!existingSpans) continue;
    const wonConcurrently = startedAtSeq !== undefined && (existing.storedSeq ?? 0) > startedAtSeq;
    if (!wonConcurrently) continue;
    if (existingSingle) {
      if (existing.policyVersion === 3 && (!existing.officialSnapshot || incomingIsV2Month)) {
        return existing;
      }
      if (
        existing.policyVersion === 2 &&
        existing.officialSnapshot &&
        incomingOffVer &&
        existing.officialSnapshot.version !== incomingOffVer
      ) {
        return existing;
      }
      if (
        existing.policyVersion === 3 &&
        existing.officialSnapshot &&
        incomingOffVer &&
        existing.officialSnapshot.version !== incomingOffVer
      ) {
        return existing;
      }
    } else {
      const existingHasV3 = existing.monthRevisions?.[targetMonth] !== undefined;
      const existingHasOff = Boolean(existing.officialMonths?.includes(targetMonth));
      const existingOffVer = existing.officialMonthVersions?.[targetMonth] || '';
      if (existingHasV3 && (!existingHasOff || incomingIsV2Month)) {
        return existing;
      }
      if (existingHasOff && incomingOffVer && existingOffVer && existingOffVer !== incomingOffVer) {
        return existing;
      }
    }
  }
  return undefined;
};

/**
 * R4-08, R5-11, R7-10, R7-12, R8-07, R16-03, R17-03 & R22-01: Returns true if ANY cached
 * single-month OR combined entry supersedes `part` for `targetMonth` (even after single-month
 * LRU eviction).
 */
export const hasNewerCachedReportForMonth = (
  reports: Iterable<CachedReportEntry>,
  targetMonth: string,
  part: CudyrReportDataset,
  sinceSeq: number
): boolean => {
  for (const existing of reports) {
    const existingSingle =
      existing.from.slice(0, 7) === targetMonth && existing.to.slice(0, 7) === targetMonth;
    const existingSpans =
      existing.from.slice(0, 7) <= targetMonth && existing.to.slice(0, 7) >= targetMonth;
    if (!existingSpans) continue;
    const existingNeedsVerify = Boolean(existing.cacheVerificationRequired);
    const wonConcurrently = (existing.storedSeq ?? 0) > sinceSeq;
    if (existingSingle) {
      if (existing.policyVersion === 2 && existing.officialSnapshot && part.policyVersion === 3) {
        if (!existingNeedsVerify) return true;
      }
      if (
        existing.policyVersion === 3 &&
        part.policyVersion === 2 &&
        Boolean(part.officialSnapshot)
      ) {
        return true;
      }
      if (
        existing.policyVersion === 2 &&
        existing.officialSnapshot &&
        part.policyVersion === 2 &&
        part.officialSnapshot &&
        existing.officialSnapshot.version !== part.officialSnapshot.version &&
        (Date.parse(existing.officialSnapshot.savedAt) >=
          Date.parse(part.officialSnapshot.savedAt) ||
          wonConcurrently)
      ) {
        return true;
      }
      if (
        part.policyVersion === 3 &&
        typeof part.monthRevision === 'number' &&
        existing.policyVersion === 3 &&
        typeof existing.monthRevision === 'number'
      ) {
        if (existing.monthRevision > part.monthRevision) return true;
        if (
          existing.monthRevision === part.monthRevision &&
          wonConcurrently &&
          (Boolean(existing.officialSnapshot) !== Boolean(part.officialSnapshot) ||
            (existing.officialSnapshot?.version || '') !== (part.officialSnapshot?.version || ''))
        ) {
          return true;
        }
      }
    } else {
      const existingHasV3 = existing.monthRevisions?.[targetMonth] !== undefined;
      const existingRev = existing.monthRevisions?.[targetMonth];
      const existingHasOff = Boolean(existing.officialMonths?.includes(targetMonth));
      const existingOffVer = existing.officialMonthVersions?.[targetMonth] || '';
      if (existingHasOff && !existingHasV3 && part.policyVersion === 3) {
        if (!existingNeedsVerify && wonConcurrently) return true;
      }
      if (existingHasV3 && part.policyVersion === 2 && Boolean(part.officialSnapshot)) {
        if (wonConcurrently) return true;
      }
      if (
        existingHasOff &&
        part.policyVersion === 2 &&
        part.officialSnapshot &&
        existingOffVer &&
        existingOffVer !== part.officialSnapshot.version &&
        wonConcurrently
      ) {
        return true;
      }
      if (
        part.policyVersion === 3 &&
        typeof part.monthRevision === 'number' &&
        typeof existingRev === 'number'
      ) {
        if (existingRev > part.monthRevision) return true;
        if (
          existingRev === part.monthRevision &&
          wonConcurrently &&
          (existingHasOff !== Boolean(part.officialSnapshot) ||
            (existingOffVer &&
              part.officialSnapshot?.version &&
              existingOffVer !== part.officialSnapshot.version))
        ) {
          return true;
        }
      }
    }
  }
  return false;
};

/**
 * R9-13 & R11-10: Builds `knownDays` from a cached Policy v3 full-month dataset ONLY for days
 * whose rows match canonical `cudyrReportTotals` AND client-verifiable SHA-256 `contentDigest`.
 */
export const collectValidatedKnownDays = async (
  cachedFull: CudyrReportDataset | undefined,
  targetMonth: string,
  sliceTo: string,
  canReuseCachedPayloads: boolean,
  check: () => void
): Promise<{ knownDays: Record<string, number>; cachedCoversAllKnownMonthDays: boolean }> => {
  const knownDays: Record<string, number> = {};
  const monthPrefix = `${targetMonth}-`;
  const coverageDates = new Set(
    (cachedFull?.coverage || []).map(day => day.date).filter(date => date.startsWith(monthPrefix))
  );
  let allCachedDaysDigestValid = true;
  if (canReuseCachedPayloads && cachedFull?.dayStatuses) {
    const cachedRowsByDate = new Map<string, CudyrReportDataset['rows']>();
    for (const row of cachedFull.rows || []) {
      if (!row?.date) continue;
      const list = cachedRowsByDate.get(row.date);
      if (list) list.push(row);
      else cachedRowsByDate.set(row.date, [row]);
    }
    for (const [date, status] of Object.entries(cachedFull.dayStatuses)) {
      const totals = cudyrReportTotals(cachedRowsByDate.get(date) || []);
      const rowsConsistent =
        totals.eligible === Number(status.eligible || 0) &&
        totals.categorized === Number(status.categorized || 0) &&
        totals.review === Number(status.review || 0) &&
        totals.excluded === Number(status.excluded || 0);
      const digestConsistent = rowsConsistent
        ? await cudyrDayMatchesClientContentDigest(cachedFull, date, status.contentDigest)
        : false;
      check();
      if (!digestConsistent) allCachedDaysDigestValid = false;
      if (
        date.startsWith(monthPrefix) &&
        coverageDates.has(date) &&
        digestConsistent &&
        typeof status.revision === 'number' &&
        status.revision > 0 &&
        !status.dirty
      ) {
        knownDays[date] = status.revision;
      }
    }
  }
  const cachedMonthStatusDates = Object.keys(cachedFull?.dayStatuses || {}).filter(date =>
    date.startsWith(monthPrefix)
  );
  const cachedCoversAllKnownMonthDays = Boolean(
    canReuseCachedPayloads &&
    allCachedDaysDigestValid &&
    cachedMonthStatusDates.length > 0 &&
    cachedMonthStatusDates.every(date => coverageDates.has(date)) &&
    cachedFull &&
    cachedFull.to >= sliceTo
  );
  return { knownDays, cachedCoversAllKnownMonthDays };
};
