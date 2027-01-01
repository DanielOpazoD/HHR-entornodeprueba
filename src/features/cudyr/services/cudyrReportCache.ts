import type { CudyrReportDataset } from '@/types/domain/cudyrReport';
import { onSessionChange } from '@/services/session/sessionStorageTransition';
import { sliceCudyrReportDataset } from '@/services/cudyr/cudyrMonthProjectionMerge';

const STORAGE_KEY = 'hhr_cudyr_report_cache_v11';
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface CachedCudyrReport extends CudyrReportDataset {
  loadedAt: string;
  readStartedAt?: string;
  indicatorSyncAt?: string;
  cacheVerificationRequired?: boolean;
}

type CacheInvalidationKind = 'invalidated' | 'revalidate';
type CacheInvalidationListener = (month: string, kind: CacheInvalidationKind) => void;

interface SessionCacheState {
  scope: string;
  epoch: number;
  globalMonthEpoch: number;
  monthEpochs: Map<string, number>;
  monthDataVersions: Map<string, number>;
  /** Months the server rejected with `data-loss`: only a complete `full` read clears them. */
  auditRequired: Set<string>;
  reports: Map<string, CachedCudyrReport>;
  listeners: Set<CacheInvalidationListener>;
}

const caches = new WeakMap<object, SessionCacheState>();
const activeReportMaps = new Set<Map<string, CachedCudyrReport>>();
let cacheSessionEpoch = 0;

const rangeKey = (from: string, to: string) => `${from}:${to}`;
export const lastDayOfMonth = (month: string): string =>
  new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0))
    .toISOString()
    .slice(0, 10);

/** Older payloads had no separate read flag: retain their conservative issue handling. */
export const cudyrReportReadIncomplete = (report: CudyrReportDataset): boolean =>
  (report.readIncomplete ?? Boolean(report.issues.length)) ||
  report.coverage.some(day => day.state === 'error');

/** A displayed copy is exportable only when complete, verified, and error-free. */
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

export const monthsSpannedByRange = (from: string, to: string): string[] => {
  const startMonth = from.slice(0, 7);
  const endMonth = to.slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(startMonth) || !/^\d{4}-\d{2}$/.test(endMonth) || startMonth > endMonth)
    return [];
  const months: string[] = [];
  let [year = 2026, month = 1] = startMonth.split('-').map(Number);
  while (months.length < 12) {
    const current = `${year}-${String(month).padStart(2, '0')}`;
    months.push(current);
    if (current >= endMonth) break;
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return months;
};

const isValidCachedReport = (value: unknown): value is CachedCudyrReport => {
  if (!value || typeof value !== 'object') return false;
  const report = value as Partial<CachedCudyrReport>;
  return (
    report.schemaVersion === 1 &&
    typeof report.from === 'string' &&
    typeof report.to === 'string' &&
    ISO_DATE_RE.test(report.from) &&
    ISO_DATE_RE.test(report.to) &&
    Number.isFinite(Date.parse(report.loadedAt || report.generatedAt || '')) &&
    Array.isArray(report.rows) &&
    Array.isArray(report.coverage) &&
    Array.isArray(report.issues)
  );
};

onSessionChange(() => {
  cacheSessionEpoch += 1;
  activeReportMaps.forEach(reports => reports.clear());
  activeReportMaps.clear();
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* Storage cleanup failures must not block session transitions. */
  }
});

const MONTH_RE = /^\d{4}-\d{2}$/;
const restoredCounters = (value: unknown): Array<[string, number]> =>
  value && typeof value === 'object'
    ? Object.entries(value).filter(
        (entry): entry is [string, number] =>
          MONTH_RE.test(entry[0]) && Number.isInteger(entry[1]) && entry[1] >= 0
      )
    : [];

const restoreFromSessionStorage = (scope: string, state: SessionCacheState) => {
  try {
    if (typeof sessionStorage === 'undefined') return;
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || 'null');
    if (saved?.scope !== scope || !Array.isArray(saved.reports)) return;
    for (const item of saved.reports) {
      if (isValidCachedReport(item)) {
        state.reports.set(rangeKey(item.from, item.to), item);
      }
    }
    // The census indicator outlives a page reload with the epoch it was read at, so the counters
    // it is compared against must survive too; restarting them at 0 would revive a stale figure.
    const { globalMonthEpoch } = saved;
    if (Number.isInteger(globalMonthEpoch) && globalMonthEpoch >= 0) {
      state.globalMonthEpoch = globalMonthEpoch;
    }
    for (const [month, n] of restoredCounters(saved.monthEpochs)) state.monthEpochs.set(month, n);
    for (const [month, n] of restoredCounters(saved.monthDataVersions)) {
      state.monthDataVersions.set(month, n);
    }
    if (Array.isArray(saved.auditRequired)) {
      for (const month of saved.auditRequired) {
        if (typeof month === 'string' && MONTH_RE.test(month)) state.auditRequired.add(month);
      }
    }
  } catch {
    /* Ignore invalid session cache; Firebase remains authoritative. */
  }
};

const persistToSessionStorage = (state: SessionCacheState) => {
  const write = (reports: CachedCudyrReport[]) =>
    sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        scope: state.scope,
        reports,
        globalMonthEpoch: state.globalMonthEpoch,
        monthEpochs: Object.fromEntries(state.monthEpochs),
        monthDataVersions: Object.fromEntries(state.monthDataVersions),
        auditRequired: [...state.auditRequired],
      })
    );
  try {
    if (typeof sessionStorage === 'undefined') return;
    try {
      write([...state.reports.values()].filter(report => !report.localPendingApplied).slice(-6));
    } catch {
      // Over quota: drop the reports (Firebase has them), never the audit marks and counters.
      write([]);
    }
  } catch {
    /* Quota failures leave the in-memory cache usable. */
  }
};

/**
 * Simple session-owned read cache for monthly CUDYR projections.
 * Firebase remains authoritative; on any invalidation or error we fail closed and re-read.
 */
export const cudyrReportCache = (owner: object, scope: string, persist: boolean) => {
  let state = caches.get(owner);
  if (!state || state.scope !== scope || state.epoch !== cacheSessionEpoch) {
    if (state) activeReportMaps.delete(state.reports);
    state = {
      scope,
      epoch: cacheSessionEpoch,
      globalMonthEpoch: 0,
      monthEpochs: new Map(),
      monthDataVersions: new Map(),
      auditRequired: new Set(),
      reports: new Map(),
      listeners: new Set(),
    };
    caches.set(owner, state);
    activeReportMaps.add(state.reports);
    if (persist && scope) restoreFromSessionStorage(scope, state);
  }
  const { reports, listeners, monthEpochs, monthDataVersions, auditRequired } = state;
  const epochFor = (month: string): number =>
    state!.globalMonthEpoch + (monthEpochs.get(month) ?? 0);
  const bumpMonthEpoch = (month: string) => {
    if (month === '*') {
      state!.globalMonthEpoch += 1;
      return;
    }
    monthEpochs.set(month, (monthEpochs.get(month) ?? 0) + 1);
  };
  const bumpMonthDataVersion = (month: string) => {
    monthDataVersions.set(month, (monthDataVersions.get(month) ?? 0) + 1);
  };
  const save = () => {
    if (!persist || !scope || state!.epoch !== cacheSessionEpoch) return;
    persistToSessionStorage(state!);
  };
  const notify = (month: string, kind: CacheInvalidationKind) => {
    for (const listener of [...listeners]) listener(month, kind);
  };

  const invalidateMonth = (month: string) => {
    if (state!.epoch !== cacheSessionEpoch) return;
    bumpMonthEpoch(month);
    for (const [id, report] of [...reports.entries()]) {
      if (month === '*' || (report.from.slice(0, 7) <= month && report.to.slice(0, 7) >= month)) {
        reports.delete(id);
      }
    }
    save();
    notify(month, 'invalidated');
  };

  return {
    get(from: string, to: string): CachedCudyrReport | undefined {
      if (state!.epoch !== cacheSessionEpoch) return undefined;
      const exact = reports.get(rangeKey(from, to));
      if (exact) return exact;
      if (from.slice(0, 7) !== to.slice(0, 7)) return undefined;
      let covering: CachedCudyrReport | undefined;
      for (const candidate of reports.values()) {
        if (candidate.from <= from && candidate.to >= to && !cudyrReportReadIncomplete(candidate)) {
          const candTime = Date.parse(candidate.loadedAt || candidate.generatedAt || '') || 0;
          const covTime = covering
            ? Date.parse(covering.loadedAt || covering.generatedAt || '') || 0
            : -1;
          if (
            !covering ||
            candTime > covTime ||
            (candTime === covTime && candidate.to > covering.to)
          ) {
            covering = candidate;
          }
        }
      }
      if (!covering) return undefined;
      return {
        ...sliceCudyrReportDataset(covering, from, to),
        loadedAt: covering.loadedAt,
        readStartedAt: covering.readStartedAt,
        indicatorSyncAt: covering.indicatorSyncAt,
        cacheVerificationRequired: covering.cacheVerificationRequired,
      };
    },

    getFullMonth(month: string): CachedCudyrReport | undefined {
      if (state!.epoch !== cacheSessionEpoch) return undefined;
      return reports.get(rangeKey(`${month}-01`, lastDayOfMonth(month)));
    },

    epochFor(month: string): number {
      if (state!.epoch !== cacheSessionEpoch) return -1;
      return epochFor(month);
    },

    indicatorEpochFor(month: string): number {
      if (state!.epoch !== cacheSessionEpoch) return -1;
      return epochFor(month) + (monthDataVersions.get(month) ?? 0);
    },

    put(
      report: CudyrReportDataset & { readStartedAt?: string; indicatorSyncAt?: string },
      expectedMonthEpoch?: number,
      options?: { audited?: boolean }
    ): boolean {
      if (state!.epoch !== cacheSessionEpoch) return false;
      if (
        report.readViewSnapshot ||
        report.localPendingApplied ||
        cudyrReportReadIncomplete(report)
      )
        return false;
      const singleMonth =
        report.from.slice(0, 7) === report.to.slice(0, 7) ? report.from.slice(0, 7) : '';
      if (
        singleMonth &&
        expectedMonthEpoch !== undefined &&
        epochFor(singleMonth) !== expectedMonthEpoch
      ) {
        return false;
      }
      if (singleMonth && auditRequired.has(singleMonth)) {
        if (!options?.audited) return false;
        auditRequired.delete(singleMonth);
      }
      const existingFull = singleMonth
        ? reports.get(rangeKey(`${singleMonth}-01`, lastDayOfMonth(singleMonth)))
        : undefined;
      if (
        existingFull?.policyVersion === 3 &&
        report.policyVersion === 3 &&
        typeof existingFull.monthRevision === 'number' &&
        typeof report.monthRevision === 'number' &&
        report.monthRevision < existingFull.monthRevision
      ) {
        return false;
      }
      const changedMonthContent = Boolean(
        singleMonth &&
        (!existingFull ||
          existingFull.monthRevision !== report.monthRevision ||
          existingFull.officialSnapshot?.version !== report.officialSnapshot?.version)
      );
      const entry: CachedCudyrReport = {
        ...report,
        loadedAt: report.loadedAt || new Date().toISOString(),
        cacheVerificationRequired: false,
      };
      // If a wider official copy with the same version is already cached, refresh its timestamps
      // in place instead of storing a duplicate narrower slice.
      if (entry.officialSnapshot?.version) {
        for (const [id, existing] of reports.entries()) {
          if (
            existing.officialSnapshot?.version === entry.officialSnapshot.version &&
            existing.from <= entry.from &&
            existing.to >= entry.to &&
            (existing.from < entry.from || existing.to > entry.to)
          ) {
            reports.set(id, {
              ...existing,
              loadedAt: entry.loadedAt,
              readStartedAt: entry.readStartedAt ?? existing.readStartedAt,
              indicatorSyncAt: entry.indicatorSyncAt ?? existing.indicatorSyncAt,
              cacheVerificationRequired: false,
            });
            save();
            return true;
          }
        }
      }
      // Evict narrower cached slices covered by this range so updates never leave stale sub-ranges.
      for (const [id, existing] of [...reports.entries()]) {
        if (existing.from >= entry.from && existing.to <= entry.to) {
          reports.delete(id);
        }
      }
      reports.set(rangeKey(entry.from, entry.to), entry);
      if (changedMonthContent) bumpMonthDataVersion(singleMonth);
      save();
      return true;
    },

    invalidateMonth,

    /**
     * The server found missing or altered evidence (`data-loss`). A routine `control` read does not
     * look at that evidence, so the month stays blocked until a `full` read verifies it.
     */
    requireFullAudit(month: string) {
      if (state!.epoch !== cacheSessionEpoch) return;
      auditRequired.add(month);
      invalidateMonth(month);
    },

    needsFullAudit: (month: string): boolean => auditRequired.has(month),

    requireVerification(options?: { notifyConsumers?: boolean }) {
      if (state!.epoch !== cacheSessionEpoch) return;
      for (const [id, report] of reports) {
        reports.set(id, { ...report, cacheVerificationRequired: true });
      }
      if (options?.notifyConsumers) bumpMonthEpoch('*');
      save();
      if (options?.notifyConsumers) notify('*', 'revalidate');
    },

    clear() {
      if (state!.epoch !== cacheSessionEpoch) return;
      reports.clear();
      save();
    },

    hasDifferentRevision(date: string, version: string): boolean {
      return [...reports.values()].some(
        report =>
          !(report.dayStatuses?.[date]?.state === 'conforme' && !report.dayStatuses[date]?.dirty) &&
          report.coverage.some(day => day.date === date && day.recordVersion !== version)
      );
    },

    subscribeInvalidation(listener: CacheInvalidationListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};
