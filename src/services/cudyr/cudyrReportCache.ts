import type { CudyrReportDataset } from '@/types/domain/cudyrReport';
import { onSessionChange } from '@/services/session/sessionStorageTransition';
import {
  type CachedReportEntry,
  cudyrReportReadIncomplete,
  findHigherCachedReportForMonth,
  findSupersedingOfficialMonthInCache,
  hasNewerCachedReportForMonth,
  monthsSpannedByRange,
  reportMatchesCachedMonthState,
  restoreSessionCacheState,
  stripDatasetOfficialApproval,
  syncReportIntegrityTag,
} from './cudyrReportCacheIntegrity';

import {
  type MonthWatermark,
  applyObservedV2Watermark,
  applyObservedV3Watermark,
  evictOrInvalidateReportsForMonth,
  findSupersedingForIncomingV2,
  guardReportAgainstWatermarks,
  hasNewerPolicyV2InState,
  invalidateDisplacedReportsForMonth,
  invalidateWatermarkMonth,
  isIncomingSupersededByWatermark,
  isPartSupersededByWatermark,
  persistSessionCacheSnapshot,
  recordReportWatermarks,
  sliceCachedReportRange,
} from './cudyrReportCacheWatermarks';

export {
  cudyrReportIsVerified,
  cudyrReportReadIncomplete,
  monthsSpannedByRange,
  reduceCudyrReportInvalidation,
  stripDatasetEvidenceAndApprovals,
  stripDatasetOfficialApproval,
} from './cudyrReportCacheIntegrity';

type CachedReport = CachedReportEntry;

export interface CacheInvalidationMeta {
  policyVersion?: 2 | 3;
  monthRevision?: number;
  officialVersion?: string;
  hasOfficial?: boolean;
}

type CacheInvalidationListener = (
  month: string,
  reason: 'evidence' | 'v2_evicted' | 'superseded' | 'incomplete' | 'mutation',
  meta?: CacheInvalidationMeta
) => void;

const STORAGE_KEY = 'hhr_cudyr_report_cache_v11';
const caches = new WeakMap<
  object,
  {
    scope: string;
    epoch: number;
    seq: number;
    evidenceInvalidationSeq: Map<string, number>;
    v2EvictedSeq: Map<string, number>;
    explicitEvictionSeq: Map<string, number>;
    supersededSeq: Map<string, number>;
    incompleteSeq: Map<string, number>;
    fullRevalidationSeq: Map<string, number>;
    monthWatermarks: Map<string, MonthWatermark>;
    listeners: Set<CacheInvalidationListener>;
    reports: Map<string, CachedReport>;
  }
>();
const activeReportMaps = new Set<Map<string, CachedReport>>();
let cacheSessionEpoch = 0;
const key = (from: string, to: string) => `${from}:${to}`;

onSessionChange(() => {
  cacheSessionEpoch += 1;
  activeReportMaps.forEach(reports => reports.clear());
  activeReportMaps.clear();
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    /* Storage cleanup failures must not block session transitions. */
  }
});

/** Session-owned read cache. Firebase remains authoritative; browser storage is expendable. */
export const cudyrReportCache = (owner: object, scope: string, persist: boolean) => {
  let entry = caches.get(owner);
  if (!entry || entry.scope !== scope || entry.epoch !== cacheSessionEpoch) {
    if (entry) activeReportMaps.delete(entry.reports);
    entry = {
      scope,
      epoch: cacheSessionEpoch,
      seq: 0,
      evidenceInvalidationSeq: new Map(),
      v2EvictedSeq: new Map(),
      explicitEvictionSeq: new Map(),
      supersededSeq: new Map(),
      incompleteSeq: new Map(),
      fullRevalidationSeq: new Map(),
      monthWatermarks: new Map(),
      listeners: new Set(),
      reports: new Map(),
    };
    caches.set(owner, entry);
    activeReportMaps.add(entry.reports);
    if (persist) {
      restoreSessionCacheState(STORAGE_KEY, scope, entry);
    }
  }
  const reports = entry.reports;
  const save = () => {
    // R12-12: Never let an old-session cache handle overwrite `sessionStorage` after a session switch!
    if (!persist || entry!.epoch !== cacheSessionEpoch) return;
    persistSessionCacheSnapshot(STORAGE_KEY, scope, entry!, syncReportIntegrityTag);
  };
  const evidenceInvalidatedSince = (month: string, startedAtSeq: number): boolean =>
    (entry!.evidenceInvalidationSeq.get(month) ?? 0) > startedAtSeq ||
    (entry!.evidenceInvalidationSeq.get('*') ?? 0) > startedAtSeq;
  return {
    currentSeq(): number {
      return entry!.seq;
    },
    evidenceInvalidatedSince,
    v2EvictedSince(month: string, sinceSeq: number): boolean {
      return (entry!.v2EvictedSeq.get(month) ?? 0) > sinceSeq;
    },
    /** R28-06: True only when `evictPolicyV2(month)` was explicitly invoked after `sinceSeq`. */
    explicitlyEvictedSince(month: string, sinceSeq: number): boolean {
      return (entry!.explicitEvictionSeq.get(month) ?? 0) > sinceSeq;
    },
    supersededSince(month: string, sinceSeq: number): boolean {
      return (
        (entry!.supersededSeq.get(month) ?? 0) > sinceSeq ||
        (entry!.v2EvictedSeq.get(month) ?? 0) > sinceSeq
      );
    },
    incompleteInvalidatedSince(month: string, sinceSeq: number): boolean {
      return (entry!.incompleteSeq.get(month) ?? 0) > sinceSeq;
    },
    needsFullRevalidation(month: string): boolean {
      return (
        (entry!.fullRevalidationSeq.get(month) ?? 0) > 0 ||
        (entry!.fullRevalidationSeq.get('*') ?? 0) > 0
      );
    },
    /** R21-02 & R24-04: True if ANY cached report OR persisted month watermark tracks `month`. */
    hasCachedMonth(month: string): boolean {
      if (entry!.monthWatermarks.has(month)) return true;
      for (const r of reports.values()) {
        if (r.from.slice(0, 7) <= month && r.to.slice(0, 7) >= month) return true;
      }
      return false;
    },
    /** R24-02 & R24-05: Exposes the authoritative per-month watermark (read-only). */
    getMonthWatermark(month: string): Readonly<MonthWatermark> | undefined {
      return entry!.monthWatermarks.get(month);
    },
    /** R24-02: True when a month is already known to be Policy v3 (even after payload LRU eviction). */
    hasAuthoritativeV3(month: string): boolean {
      const wm = entry!.monthWatermarks.get(month);
      return Boolean(wm && wm.policyVersion === 3 && typeof wm.monthRevision === 'number');
    },
    /** R27-04: True when a month has an authoritative Policy v3 or Policy v2 official watermark. */
    hasAuthoritativeMonth(month: string): boolean {
      const wm = entry!.monthWatermarks.get(month);
      return Boolean(
        wm &&
        ((wm.policyVersion === 3 && typeof wm.monthRevision === 'number') ||
          (wm.policyVersion === 2 && wm.hasOfficial))
      );
    },
    observeAuthoritativeV3Revision(
      month: string,
      revision: number,
      hasOfficial: boolean,
      sinceSeq?: number,
      officialVersion?: string
    ): void {
      if (entry!.epoch !== cacheSessionEpoch) return;
      if (
        sinceSeq !== undefined &&
        (this.hasNewerPolicyV2Since(month, sinceSeq) ||
          evidenceInvalidatedSince(month, sinceSeq) ||
          this.incompleteInvalidatedSince(month, sinceSeq) ||
          this.explicitlyEvictedSince(month, sinceSeq))
      ) {
        return;
      }
      const effectiveOfficial = hasOfficial && !this.needsFullRevalidation(month);
      const effectiveOfficialVersion = effectiveOfficial ? officialVersion : undefined;
      const outcome = applyObservedV3Watermark(
        entry!.monthWatermarks,
        month,
        revision,
        effectiveOfficial,
        entry!.seq + 1,
        sinceSeq,
        effectiveOfficialVersion
      );
      if (outcome === 'noop') return;
      entry!.seq += 1;
      if (outcome === 'changed') {
        entry!.supersededSeq.set(month, entry!.seq);
        if (!effectiveOfficial) entry!.v2EvictedSeq.set(month, entry!.seq);
      }
      invalidateDisplacedReportsForMonth(
        reports,
        entry!.monthWatermarks,
        month,
        stripDatasetOfficialApproval
      );
      save();
      if (outcome === 'changed') {
        const meta: CacheInvalidationMeta = {
          policyVersion: 3,
          monthRevision: revision,
          hasOfficial: effectiveOfficial,
          ...(effectiveOfficial && officialVersion ? { officialVersion } : {}),
        };
        for (const listener of entry!.listeners) listener(month, 'superseded', meta);
      }
    },
    /** R27-01, R27-02 & R28-01: Records/reconfirms an authoritative Policy v2 official observed by the indicator. */
    observeAuthoritativeV2Official(
      month: string,
      officialVersion?: string,
      sinceSeq?: number
    ): void {
      if (entry!.epoch !== cacheSessionEpoch || this.needsFullRevalidation(month)) return;
      if (
        sinceSeq !== undefined &&
        (evidenceInvalidatedSince(month, sinceSeq) ||
          this.incompleteInvalidatedSince(month, sinceSeq) ||
          this.v2EvictedSince(month, sinceSeq) ||
          this.explicitlyEvictedSince(month, sinceSeq))
      ) {
        return;
      }
      const outcome = applyObservedV2Watermark(
        entry!.monthWatermarks,
        month,
        officialVersion,
        entry!.seq + 1,
        sinceSeq
      );
      if (outcome === 'noop') return;
      entry!.seq += 1;
      if (outcome === 'reconfirmed') {
        for (const [id, r] of reports) {
          if (
            r.policyVersion === 2 &&
            r.officialSnapshot &&
            r.from.slice(0, 7) === month &&
            r.to.slice(0, 7) === month &&
            (!officialVersion || r.officialSnapshot.version === officialVersion)
          ) {
            reports.set(id, { ...r, storedSeq: entry!.seq });
          }
        }
      } else {
        entry!.supersededSeq.set(month, entry!.seq);
      }
      invalidateDisplacedReportsForMonth(
        reports,
        entry!.monthWatermarks,
        month,
        stripDatasetOfficialApproval
      );
      save();
      if (outcome === 'changed') {
        const meta: CacheInvalidationMeta = {
          policyVersion: 2,
          hasOfficial: true,
          ...(officialVersion ? { officialVersion } : {}),
        };
        for (const listener of entry!.listeners) listener(month, 'superseded', meta);
      }
    },
    /** R21-03, R22-05, R22-06 & R23-06: True if ANY cached report OR persisted month watermark holds a Policy v2 official for `month` stored after `sinceSeq`. */
    hasNewerPolicyV2Since(month: string, sinceSeq: number): boolean {
      return hasNewerPolicyV2InState(entry!.monthWatermarks, reports.values(), month, sinceSeq);
    },
    /** R22-01 & R23-01: True if ANY cached report OR LRU-independent month watermark supersedes `part` for `month`. */
    hasSupersedingEntryForMonth(
      month: string,
      part: CudyrReportDataset,
      sinceSeq: number
    ): boolean {
      return (
        hasNewerCachedReportForMonth(reports.values(), month, part, sinceSeq) ||
        isPartSupersededByWatermark(entry!.monthWatermarks.get(month), part, sinceSeq)
      );
    },
    subscribeInvalidation(listener: CacheInvalidationListener): () => void {
      entry!.listeners.add(listener);
      return () => {
        entry!.listeners.delete(listener);
      };
    },
    get(from: string, to: string): CachedReport | undefined {
      const report =
        [...reports.values()]
          .filter(
            r =>
              r.from <= from &&
              r.to >= to &&
              r.from.slice(0, 7) === from.slice(0, 7) &&
              r.to.slice(0, 7) === to.slice(0, 7) &&
              !cudyrReportReadIncomplete(r)
          )
          // R5-14: Always prefer higher Policy v3 `monthRevision` (and valid v2 official over stale v3)
          // before fullEvidenceLoaded and loadedAt so a slower write never wins over a newer revision.
          .sort(
            (a, b) =>
              Number(b.policyVersion === 2 && Boolean(b.officialSnapshot)) -
                Number(a.policyVersion === 2 && Boolean(a.officialSnapshot)) ||
              (b.monthRevision ?? -1) - (a.monthRevision ?? -1) ||
              Number(Boolean(b.fullEvidenceLoaded)) - Number(Boolean(a.fullEvidenceLoaded)) ||
              Date.parse(b.loadedAt || b.generatedAt) - Date.parse(a.loadedAt || a.generatedAt)
          )[0] || reports.get(key(from, to));
      if (!report) return undefined;
      const spannedRangeMonths = monthsSpannedByRange(from, to);
      const rangeInvalidated =
        Boolean(report.fullEvidenceLoaded) &&
        spannedRangeMonths.some(m => evidenceInvalidatedSince(m, report.storedSeq ?? 0));
      const { report: baseReport, displaced } = guardReportAgainstWatermarks(
        entry!.monthWatermarks,
        report,
        spannedRangeMonths,
        stripDatasetOfficialApproval
      );
      return sliceCachedReportRange(report, baseReport, from, to, rangeInvalidated, displaced);
    },
    getFullMonth(month: string): CachedReport | undefined {
      const prefix = `${month}-01`;
      const best = [...reports.values()]
        .filter(
          r => r.from === prefix && r.to.slice(0, 7) === month && !cudyrReportReadIncomplete(r)
        )
        .sort(
          (a, b) =>
            Number(b.policyVersion === 2 && Boolean(b.officialSnapshot)) -
              Number(a.policyVersion === 2 && Boolean(a.officialSnapshot)) ||
            (b.monthRevision ?? -1) - (a.monthRevision ?? -1) ||
            b.to.localeCompare(a.to) ||
            Number(Boolean(b.fullEvidenceLoaded)) - Number(Boolean(a.fullEvidenceLoaded)) ||
            Date.parse(b.loadedAt || b.generatedAt) - Date.parse(a.loadedAt || a.generatedAt)
        )[0];
      return best
        ? guardReportAgainstWatermarks(
            entry!.monthWatermarks,
            best,
            [month],
            stripDatasetOfficialApproval
          ).report
        : undefined;
    },
    put(
      report: CudyrReportDataset & { readStartedAt?: string; indicatorSyncAt?: string },
      options?: { startedAtSeq?: number }
    ): {
      accepted: boolean;
      newerCached?: CachedReport;
      evictedV2?: boolean;
      invalidatedIncomplete?: boolean;
      needsFullRevalidation?: boolean;
      supersededByWatermark?: boolean;
    } {
      if (entry!.epoch !== cacheSessionEpoch) return { accepted: false };
      if (report.readViewSnapshot || cudyrReportReadIncomplete(report)) return { accepted: false };
      const putSpannedMonths = monthsSpannedByRange(report.from, report.to);
      // R13-03, R14-03 & R20-06: Reject ANY in-flight reply for a month invalidated by a newer
      // incomplete response OR evidence/data-loss failure (even after a later clean revalidation
      // already cleared `fullRevalidationSeq`, preventing obsolete recoveries from degrading fresh evidence)!
      if (
        options?.startedAtSeq !== undefined &&
        putSpannedMonths.some(
          m =>
            (entry!.incompleteSeq.get(m) ?? 0) > options.startedAtSeq! ||
            (entry!.evidenceInvalidationSeq.get(m) ?? 0) > options.startedAtSeq! ||
            (entry!.evidenceInvalidationSeq.get('*') ?? 0) > options.startedAtSeq! ||
            (entry!.fullRevalidationSeq.get(m) ?? 0) > options.startedAtSeq! ||
            (entry!.fullRevalidationSeq.get('*') ?? 0) > options.startedAtSeq! ||
            (entry!.explicitEvictionSeq.get(m) ?? 0) > options.startedAtSeq!
        )
      ) {
        return { accepted: false, invalidatedIncomplete: true };
      }
      // R14-03: While a month requires full revalidation after `data-loss` / audit failure,
      // block non-full v3 control snapshots from restoring verified/official cache state!
      const reportSatisfiesFullReval =
        (report.policyVersion === 2 && Boolean(report.officialSnapshot)) ||
        (report.policyVersion === 3 && Boolean(report.fullEvidenceLoaded));
      if (
        !reportSatisfiesFullReval &&
        putSpannedMonths.some(
          m =>
            (entry!.fullRevalidationSeq.get(m) ?? 0) > 0 ||
            (entry!.fullRevalidationSeq.get('*') ?? 0) > 0
        )
      ) {
        return { accepted: false, needsFullRevalidation: true };
      }

      // P1-F, R3-07, R4-08, R4-09, R5-11 & R21-01: ALWAYS run monotonic revision AND v2-precedence
      // checks FIRST across BOTH single-month AND combined spanning entries (even after LRU eviction)!
      const isSingleMonth = report.from.slice(0, 7) === report.to.slice(0, 7);
      if (report.policyVersion === 3 && typeof report.monthRevision === 'number' && isSingleMonth) {
        const higher = findHigherCachedReportForMonth(
          reports.values(),
          report,
          report.from.slice(0, 7),
          report.monthRevision,
          options?.startedAtSeq
        );
        if (higher) {
          return { accepted: false, newerCached: higher };
        }
      }
      if (report.policyVersion === 3 && report.monthRevisions) {
        for (const [m, rev] of Object.entries(report.monthRevisions)) {
          const higher = findHigherCachedReportForMonth(
            reports.values(),
            report,
            m,
            rev,
            options?.startedAtSeq
          );
          if (higher) {
            return { accepted: false, newerCached: higher };
          }
        }
      }
      // R7-10, R8-09 & R22-01: Guard combined multi-month snapshots carrying `officialMonths`
      // against BOTH newer Policy v2 versions (single OR combined) AND concurrent Policy v3 replacements!
      if (report.officialMonths?.length && options?.startedAtSeq !== undefined) {
        for (const om of report.officialMonths) {
          const higher = findSupersedingOfficialMonthInCache(
            reports.values(),
            report,
            om,
            options.startedAtSeq
          );
          if (higher) {
            return { accepted: false, newerCached: higher };
          }
          if (
            report.monthRevisions?.[om] === undefined &&
            (entry!.v2EvictedSeq.get(om) ?? 0) > options.startedAtSeq
          ) {
            return { accepted: false, evictedV2: true };
          }
        }
      }

      // R6-10, R7-11, R7-12, R8-09 & R8-10: Guard incoming Policy v2 official replies:
      // 1) Same v2 version -> allow metadata refresh (prevents self-rejection by useCudyrReport!).
      // 2) Different v2 version -> monotonic by authoritative `savedAt` (even across requireVerification
      //    and simultaneous reverse-arrival reads!), falling back to storedSeq only on equal timestamps.
      // 3) Existing Policy v3 -> reject delayed v2 when v3 won concurrently (`storedSeq > startedAtSeq`).
      if (report.policyVersion === 2 && report.officialSnapshot && isSingleMonth) {
        const reportMonth = report.from.slice(0, 7);
        const higher = findSupersedingForIncomingV2(
          reports.values(),
          report,
          reportMonth,
          options?.startedAtSeq
        );
        if (higher) {
          return { accepted: false, newerCached: higher };
        }
        // R9-11: Reject delayed Policy v2 reply if Policy v2 was evicted concurrently (e.g. by a
        // fresh Policy v3 incomplete response that did not populate `reports`!). Checked AFTER
        // returning any cached `newerCached` v3 so valid concurrent v3 returns without re-fetching.
        if (
          options?.startedAtSeq !== undefined &&
          (entry!.v2EvictedSeq.get(reportMonth) ?? 0) > options.startedAtSeq
        ) {
          return { accepted: false, evictedV2: true };
        }
      }

      // R23-01: Reject stale replies superseded by an LRU-independent per-month watermark even
      // after all payload entries for that month were evicted from the 12-entry cache!
      for (const m of putSpannedMonths) {
        if (
          isIncomingSupersededByWatermark(
            entry!.monthWatermarks.get(m),
            report,
            m,
            options?.startedAtSeq
          )
        ) {
          return { accepted: false, supersededByWatermark: true };
        }
      }

      // Ephemeral author-local offline overlays must NEVER pollute the clean server cache.
      // Only refresh freshness timestamps on the already-stored clean snapshot when present.
      if (report.localPendingApplied) {
        const cleanExisting = [...reports.values()].find(
          existing =>
            existing.from <= report.from &&
            existing.to >= report.to &&
            existing.from.slice(0, 7) === report.from.slice(0, 7) &&
            existing.to.slice(0, 7) === report.to.slice(0, 7) &&
            existing.policyVersion === report.policyVersion &&
            existing.monthRevision === report.monthRevision
        );
        if (cleanExisting) {
          entry!.seq += 1;
          reports.set(key(cleanExisting.from, cleanExisting.to), {
            ...cleanExisting,
            loadedAt: report.loadedAt || cleanExisting.loadedAt,
            readStartedAt: report.readStartedAt ?? cleanExisting.readStartedAt,
            indicatorSyncAt: report.indicatorSyncAt ?? cleanExisting.indicatorSyncAt,
            cacheVerificationRequired: false,
            storedSeq: entry!.seq,
          });
          save();
        }
        return { accepted: true };
      }

      let normalizedReport = report;
      const singleMonthKey = isSingleMonth ? report.from.slice(0, 7) : '';
      const spannedMonths = monthsSpannedByRange(report.from, report.to);
      const invalidatedInFlight = Boolean(
        options?.startedAtSeq !== undefined &&
        spannedMonths.some(m => evidenceInvalidatedSince(m, options.startedAtSeq!))
      );
      // R6-09: If an audit verification failed while this request was in flight, never allow it
      // to restore `fullEvidenceLoaded: true` in cache!
      if (invalidatedInFlight && normalizedReport.fullEvidenceLoaded) {
        normalizedReport = {
          ...normalizedReport,
          fullEvidenceLoaded: false,
          observations: [],
          captures: [],
          dischargeAudit: [],
        };
      }
      if (report.policyVersion === 3 && typeof report.monthRevision === 'number' && isSingleMonth) {
        const reportMonth = singleMonthKey;
        let sameRevisionWider: CachedReport | undefined;
        for (const existing of reports.values()) {
          if (
            existing.policyVersion !== 3 ||
            typeof existing.monthRevision !== 'number' ||
            existing.from.slice(0, 7) !== reportMonth ||
            existing.to.slice(0, 7) !== reportMonth ||
            existing.monthRevision !== report.monthRevision
          ) {
            continue;
          }
          if (
            existing.from <= report.from &&
            existing.to > report.to &&
            (existing.fullEvidenceLoaded || !normalizedReport.fullEvidenceLoaded)
          ) {
            sameRevisionWider = existing;
          }
          // R4-07, R5-09 & R6-09: Only copy `fullEvidenceLoaded` & evidence arrays from a
          // same-revision entry that covers the entire span AND was NOT invalidated!
          if (
            !invalidatedInFlight &&
            existing.fullEvidenceLoaded &&
            !existing.cacheVerificationRequired &&
            !normalizedReport.fullEvidenceLoaded &&
            existing.from <= normalizedReport.from &&
            existing.to >= normalizedReport.to
          ) {
            const reportEpisodes = new Set(
              normalizedReport.rows.map(row => row.clinicalEpisodeId).filter(Boolean)
            );
            normalizedReport = {
              ...normalizedReport,
              observations: existing.observations.filter(
                item =>
                  item.censusDate >= normalizedReport.from && item.censusDate <= normalizedReport.to
              ),
              captures: existing.captures.filter(item =>
                reportEpisodes.has(item.capture.clinicalEpisodeId)
              ),
              corrections: existing.corrections.filter(item =>
                reportEpisodes.has(item.clinicalEpisodeId)
              ),
              dischargeAudit: existing.dischargeAudit.filter(item =>
                reportEpisodes.has(item.clinicalEpisodeId)
              ),
              fullEvidenceLoaded: true,
            };
          }
        }
        if (sameRevisionWider) {
          return { accepted: true };
        }
      }
      // A derived official prefix must not evict its reusable full-month projection.
      const full =
        normalizedReport.officialSnapshot &&
        [...reports.values()].find(
          existing =>
            existing.from === normalizedReport.from &&
            existing.to.slice(0, 7) === normalizedReport.to.slice(0, 7) &&
            existing.to > normalizedReport.to &&
            existing.officialSnapshot?.version === normalizedReport.officialSnapshot?.version
        );
      if (full) {
        entry!.seq += 1;
        reports.set(key(full.from, full.to), {
          ...full,
          loadedAt: normalizedReport.loadedAt || full.loadedAt,
          readStartedAt: normalizedReport.readStartedAt,
          indicatorSyncAt: normalizedReport.indicatorSyncAt,
          cacheVerificationRequired: false,
          storedSeq: entry!.seq,
        });
        save();
        return { accepted: true };
      }
      // R5-11, R6-11, R10-11 & R11-09: Evict superseded opposite-policy entries AND stale
      // multi-month combined entries spanning `reportMonth`, then notify mounted hooks on any
      // policy/revision/official transition!
      let supersededNotification: { month: string; meta: CacheInvalidationMeta } | null = null;
      let recordV2EvictedMonth = '';
      if (isSingleMonth) {
        const reportMonth = normalizedReport.from.slice(0, 7);
        const existingSingleMatchesState = reportMatchesCachedMonthState(
          reports.values(),
          reportMonth,
          normalizedReport
        );
        let evictedForMonth = false;
        if (normalizedReport.policyVersion === 2 && normalizedReport.officialSnapshot) {
          for (const [id, existing] of reports) {
            const isSingleV3OrLegacy =
              (existing.policyVersion === 3 ||
                (existing.policyVersion !== 2 && !existing.officialSnapshot)) &&
              existing.from.slice(0, 7) === reportMonth &&
              existing.to.slice(0, 7) === reportMonth;
            const isStaleCombinedV2 =
              existing.from.slice(0, 7) !== existing.to.slice(0, 7) &&
              existing.from.slice(0, 7) <= reportMonth &&
              existing.to.slice(0, 7) >= reportMonth &&
              (!existing.officialMonths?.includes(reportMonth) ||
                existing.officialMonthVersions?.[reportMonth] !==
                  normalizedReport.officialSnapshot.version);
            if (isSingleV3OrLegacy || isStaleCombinedV2) {
              reports.delete(id);
              evictedForMonth = true;
            }
          }
          // R18-04: Do not bump `supersededSeq` on an identical re-read of the same official version!
          if (!existingSingleMatchesState || evictedForMonth) {
            supersededNotification = {
              month: reportMonth,
              meta: {
                policyVersion: 2,
                officialVersion: normalizedReport.officialSnapshot.version,
                hasOfficial: true,
              },
            };
          }
        } else if (normalizedReport.policyVersion === 3) {
          for (const [id, existing] of reports) {
            const isSingleV2 =
              existing.policyVersion === 2 &&
              existing.from.slice(0, 7) === reportMonth &&
              existing.to.slice(0, 7) === reportMonth;
            // R12-13: Evict ANY combined multi-month entry spanning `reportMonth` whose revision,
            // official status, or official version no longer matches `normalizedReport`!
            const isStaleCombined =
              existing.from.slice(0, 7) !== existing.to.slice(0, 7) &&
              existing.from.slice(0, 7) <= reportMonth &&
              existing.to.slice(0, 7) >= reportMonth &&
              (existing.monthRevisions?.[reportMonth] !== normalizedReport.monthRevision ||
                Boolean(existing.officialMonths?.includes(reportMonth)) !==
                  Boolean(normalizedReport.officialSnapshot) ||
                (Boolean(normalizedReport.officialSnapshot?.version) &&
                  existing.officialMonthVersions?.[reportMonth] !==
                    normalizedReport.officialSnapshot?.version));
            if (isSingleV2 || isStaleCombined) {
              reports.delete(id);
              evictedForMonth = true;
            }
          }
          if (!normalizedReport.officialSnapshot) {
            recordV2EvictedMonth = reportMonth;
          }
          if (!existingSingleMatchesState || evictedForMonth) {
            supersededNotification = {
              month: reportMonth,
              meta: {
                policyVersion: 3,
                monthRevision: normalizedReport.monthRevision,
                officialVersion: normalizedReport.officialSnapshot?.version || '',
                hasOfficial: Boolean(normalizedReport.officialSnapshot),
              },
            };
          }
        }
      }
      // A larger monthly range supersedes its cached prefixes (EXCEPT R5-14: never delete a
      // narrower same-revision `full` entry when storing a wider `control` entry!), and a newer
      // prefix invalidates any older superset covering the same month.
      const incomingAt = Date.parse(
        normalizedReport.loadedAt || normalizedReport.generatedAt || ''
      );
      for (const [id, existing] of reports) {
        if (
          existing.from !== normalizedReport.from ||
          existing.to.slice(0, 7) !== normalizedReport.to.slice(0, 7)
        ) {
          continue;
        }
        if (existing.to <= normalizedReport.to) {
          const preserveNarrowFull =
            existing.to < normalizedReport.to &&
            existing.policyVersion === 3 &&
            normalizedReport.policyVersion === 3 &&
            existing.monthRevision === normalizedReport.monthRevision &&
            Boolean(existing.fullEvidenceLoaded) &&
            !normalizedReport.fullEvidenceLoaded;
          if (!preserveNarrowFull) {
            reports.delete(id);
          }
        } else {
          const existingAt = Date.parse(existing.loadedAt || existing.generatedAt || '');
          if (
            !Number.isFinite(existingAt) ||
            !Number.isFinite(incomingAt) ||
            existingAt <= incomingAt
          ) {
            reports.set(id, { ...existing, cacheVerificationRequired: true });
          }
        }
      }
      entry!.seq += 1;
      if (reportSatisfiesFullReval) {
        for (const m of putSpannedMonths) {
          const reqSeq = entry!.fullRevalidationSeq.get(m) ?? 0;
          if (
            reqSeq > 0 &&
            (options?.startedAtSeq === undefined || options.startedAtSeq >= reqSeq)
          ) {
            entry!.fullRevalidationSeq.delete(m);
          }
        }
        const wildSeq = entry!.fullRevalidationSeq.get('*') ?? 0;
        if (
          wildSeq > 0 &&
          (options?.startedAtSeq === undefined || options.startedAtSeq >= wildSeq)
        ) {
          entry!.fullRevalidationSeq.delete('*');
        }
      }
      if (recordV2EvictedMonth) {
        entry!.v2EvictedSeq.set(recordV2EvictedMonth, entry!.seq);
      }
      if (supersededNotification) {
        entry!.supersededSeq.set(supersededNotification.month, entry!.seq);
      }
      recordReportWatermarks(
        entry!.monthWatermarks,
        normalizedReport,
        putSpannedMonths,
        entry!.seq
      );
      reports.set(key(normalizedReport.from, normalizedReport.to), {
        ...normalizedReport,
        cacheVerificationRequired: invalidatedInFlight,
        storedSeq: entry!.seq,
      });
      while (reports.size > 12) reports.delete(reports.keys().next().value!);
      save();
      if (supersededNotification) {
        for (const listener of entry!.listeners) {
          listener(supersededNotification.month, 'superseded', supersededNotification.meta);
        }
      }
      return { accepted: true };
    },
    /** R5-09, R6-09, R7-13 & R14-03: Clears full evidence, strips official approval, and locks the month until a fresh verified `full` revalidation succeeds! */
    invalidateFullEvidence(month?: string) {
      if (entry!.epoch !== cacheSessionEpoch) return;
      entry!.seq += 1;
      const target = month || '*';
      entry!.evidenceInvalidationSeq.set(target, entry!.seq);
      entry!.fullRevalidationSeq.set(target, entry!.seq);
      invalidateWatermarkMonth(entry!.monthWatermarks, target, entry!.seq, false);
      for (const [id, report] of reports) {
        if (month && (report.to.slice(0, 7) < month || report.from.slice(0, 7) > month)) {
          continue;
        }
        reports.set(id, {
          ...stripDatasetOfficialApproval(report, target),
          fullEvidenceLoaded: false,
          observations: [],
          captures: [],
          dischargeAudit: [],
          cacheVerificationRequired: true,
        });
      }
      save();
      // R9-12 & R14-03: Notify ALL mounted hooks (control & full) to drop stale official/evidence state!
      for (const listener of entry!.listeners) listener(target, 'evidence');
    },
    /** R12-14 & R13-03: Invalidates ALL cached entries & mounted consumers overlapping `month` on an incomplete Policy v3 reply (`control` or `full`), bumping `incompleteSeq` and stripping officiality. */
    invalidateIncompleteMonth(month: string) {
      if (entry!.epoch !== cacheSessionEpoch) return;
      entry!.seq += 1;
      entry!.incompleteSeq.set(month, entry!.seq);
      entry!.v2EvictedSeq.set(month, entry!.seq);
      entry!.supersededSeq.set(month, entry!.seq);
      invalidateWatermarkMonth(entry!.monthWatermarks, month, entry!.seq, true);
      evictOrInvalidateReportsForMonth(reports, month, stripDatasetOfficialApproval);
      save();
      for (const listener of entry!.listeners) listener(month, 'incomplete');
    },
    /** R8-07, R9-11, R9-15 & R30-02: Evicts cached Policy v2 & combined officialMonths entries for `month`, marks remaining overlapping entries unverified, and records a tombstone seq. */
    evictPolicyV2(month: string) {
      if (entry!.epoch !== cacheSessionEpoch) return;
      entry!.seq += 1;
      entry!.v2EvictedSeq.set(month, entry!.seq);
      entry!.explicitEvictionSeq.set(month, entry!.seq);
      entry!.supersededSeq.set(month, entry!.seq);
      invalidateWatermarkMonth(entry!.monthWatermarks, month, entry!.seq, true);
      evictOrInvalidateReportsForMonth(reports, month, stripDatasetOfficialApproval);
      save();
      for (const listener of entry!.listeners) listener(month, 'v2_evicted');
    },
    requireVerification(options?: { notifyConsumers?: boolean }) {
      if (entry!.epoch !== cacheSessionEpoch) return;
      entry!.seq += 1;
      for (const [id, report] of reports)
        reports.set(id, { ...report, cacheVerificationRequired: true });
      save();
      if (options?.notifyConsumers) entry!.listeners.forEach(l => l('*', 'mutation'));
    },
    clear() {
      if (entry!.epoch !== cacheSessionEpoch) return;
      reports.clear();
      entry!.fullRevalidationSeq.clear();
      entry!.monthWatermarks.clear();
      save();
    },
    hasDifferentRevision(date: string, version: string) {
      return [...reports.values()].some(
        report =>
          !(report.dayStatuses?.[date]?.state === 'conforme' && !report.dayStatuses[date]?.dirty) &&
          report.coverage.some(day => day.date === date && day.recordVersion !== version)
      );
    },
  };
};
